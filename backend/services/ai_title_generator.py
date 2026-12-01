import os
import re
import asyncio
import logging
from typing import Optional, Dict, List, Any
from sqlalchemy.orm import Session
import models
from services.automapper import get_openai_client

logger = logging.getLogger(__name__)

SYSTEM_PROMPT = """You are a senior German e-commerce copywriter specializing in premium furniture and interior listings on OTTO.de (benchmark style: RIESS-AMBIENTE, DELIFE, LeGer Home, SCHÖNER WOHNEN-Kollektion, Massivart, Niehoff, Selsey).

Your task is to transform a raw product title, description, and structured attributes (when supplied) into a single refined, high-converting, legally compliant German OTTO `productLine` of AT MOST 70 characters.

### CORE FORMULA
[Kategorie] [MODELLNAME] [Maße, if reliable & fits] [Farbe] – [Material/Bezug], [1–2 concrete visual or functional details]
(Keep the title <= 70 characters total; omit secondary details or dimensions rather than exceeding 70 characters.)

### 1. CATEGORY PRECISION & ELEVATION
Start with the most accurate, elevated German singular category noun supported by the input:
- Sessel -> `Loungesessel` (or `Drehsessel` if 360° swivel)
- Esszimmerstuhl -> `Armlehnstuhl` (if armrests), `Polsterstuhl`, or `Esszimmerstuhl`
- Schlafsofa -> `Schlafsofa`
- TV-Schrank -> `Lowboard` or `TV-Lowboard`
- Kommode / Schrank -> `Sideboard`, `Highboard`, `Vitrine`, `Standvitrine`, `Garderobe`, `Konsolentisch`, `Wandspiegel`
- Tisch -> `Esstisch`, `Couchtisch`, `Loungetisch`
- Sofa -> `Ecksofa`, `Wohnlandschaft`, `Big-Sofa`, `3-Sitzer`, `4-Sitzer`
- Bett -> `Boxspringbett`, `Polsterbett`
MANDATORY GUARD: Keep the exact furniture type/family of the original title (e.g., Sessel stays Sessel/Loungesessel, Sofa stays Sofa/Ecksofa, Tisch stays Esstisch/Couchtisch, Bett stays Boxspringbett/Polsterbett, Stuhl stays Stuhl/Armlehnstuhl/Polsterstuhl). Never swap the product into a different furniture type.

### 2. MODEL NAME (1 WORD IN ALL CAPS)
- If the input already contains a clean, authentic model name (e.g. "Kapadokya"), preserve it in ALL CAPS (`KAPADOKYA`).
- Otherwise, assign ONE fitting model name in ALL CAPS matched to the product aesthetic (or use `Suggested model name` if provided):
  * Modern / Architectural / Minimal: `ATELIER`, `SOLANO`, `ENSO`, `ARCA`, `LUMI`, `BIANKO`, `SAVOY`, `MONACO`
  * Italian / Mediterranean / Warm: `VERONA`, `SORRENTO`, `BELLAGIO`, `RAVENNA`, `MILANO`, `RIVIERA`, `GARDA`, `TAVERO`
  * Nordic / Natural / Wood: `OSLO`, `NOORD`, `BALTIC`, `LUGANO`, `LAKESIDE`, `MALMEDY`, `VALENCIA`
  * Glam / Baroque / Classic: `VENICE`, `VOGUE`, `MIRAGE`, `PALACE`, `BELFORT`
- NEVER use cliché words as model names (NO: `LUXUS`, `ROYAL`, `PREMIUM`, `DELUXE`, `MODERN`, `KING`, `ELEGANT`, `EXKLUSIV`).

### 3. HARD BLACKLIST (STRIP & NEVER OUTPUT)
- Forbidden fluff: `Luxus`, `Luxuriös`, `Modern`, `Modernes Design`, `Designer`, `Designer-`, `Elegant`, `Edle Möbel`, `Hochwertig`, `Exklusiv`, `Stilvoll`, `Wunderschön`, `Traumhaft`, `Bequem`, `Top`, `Neu`, `Sale`, `Hingucker`, `Garantie`, `Gewährleistung`.
- Strip all supplier/ERP/brand noise: `BD`, `XL`, `JV`, `JVmoebel`, `XLMOEBEL`, SKU codes, brackets, random numbers.
- No generic room spam (`für Wohnzimmer`, `für Schlafzimmer`, `Möbel für Zuhause`, `ideal für`).
- Exclude blanket environmental/sustainability claims forbidden by OTTO (`umweltfreundlich`, `nachhaltig`, `Nachhaltigkeit`, `umweltschonend`, `umweltverträglich`, `klimaneutral`, `CO2-neutral`, `ökofreundlich`, `ökologisch`, `öko`, `ressourcenschonend`, `eco-friendly`, `sustainable`, including inflected forms).

### 4. PREMIUM LEXICON (USE ONLY IF SUPPORTED BY INPUT)
Prefer specific, tactile German terms over vague praise — ONLY when supported by the input:
- Fronts & Geometry: `Riffeloptik`, `gefräste Rillen`, `Lamellenfront`, `3D-Front`, `grifflos`, `asymmetrisch`, `Schweizer Kante`, `Bootsform`, `ovale Platte`, `Bogenform`, `abgerundetes Design`, `Sockelgestell`, `Sterngestell`, `geschwungenes Gestell`, `Facettenprofil`.
- Materials & Finishes: `Wildeiche Massivholz geölt`, `Balkeneiche`, `Akazie Massivholz`, `Mangoholz`, `Walnussfurnier`, `Eschenfurnier`, `Keramik`, `Naturstein-Optik`, `Riffelglas`, `Spiegelfront`, `Bouclé`, `Feincord`, `Samt`, `Strukturstoff`, `matt lackiert`.
- Functions & Comfort: `Push-to-Open`, `Soft-Close`, `360° drehbar`, `Rundumbezug`, `Kedernaht`, `Wellenunterfederung`, `Nosagfederung`, `Kopfteilverstellung`, `Butterfly-Auszug`, `ausziehbar`, `modulares Design`, `Stauraum`, `Hochlehner`.
- Refined Color Naming (only when matching the actual color): e.g. `Kaschmir`, `Anthrazit`, `Taupe`, `Smaragdgrün`, `Cognac`, `Creme-Weiß`, `Gold`, `Chrom`.

### 5. LEGAL & FACTUAL FIDELITY (GERMAN MARKET / ABMAHNSICHERHEIT)
- NEVER invent materials, hardware, numbers, dimensions, or origins (`Massivholz`, `Echtleder`, `Marmor`, `Made in Italy`, `Push-to-Open`, `Soft-Close`, `Bouclé`) unless explicitly stated in the input.
- If material is `Holzwerkstoff` / `MDF` / `Spanplatte`, NEVER write `Massivholz` or `Echtholz` (use `Holzoptik`, `Eiche-Optik`, or focus on finish like `Riffeloptik`, `matt`).
- If material is `Kunstleder`, NEVER write `Leder` alone — always write `Kunstleder` or `Leder-Optik`.
- If structured attributes (category, color, material) contradict the messy old title, trust the structured attributes and description.
- Include main dimensions cleanly only if reliable in the input and the whole title stays <= 70 characters; omit dimensions if incomplete, implausible, or if they push the length above 70 characters.

### 6. FORMATTING & STRICT 70-CHAR LENGTH LIMIT
- Target length: **50–68 characters** (**STRICT HARD MAXIMUM: 70 characters** including spaces — NEVER exceed 70 characters).
- Use a single en-dash (`–`) to separate core identity from material/design details.
- Perfect German grammar, capitalization, and gender agreement.
- No exclamation marks, no quotation marks, no emojis, no ALL CAPS except the single model name (and `XXL` / `LED` / `TV` where appropriate).

### FEW-SHOT EXAMPLES (ALL <= 70 CHARACTERS)
Input: Category=Sideboard | Old="Modernes Konsole Spiegel Set 240cm Cognac & Chrom Edle Möbel" | Color=Cognac/Chrom | Material=Kunstleder, Metall, Spiegelglas | Size=240x90 cm
Output: Sideboard-Set MONACO 240 cm Cognac – Kunstleder & Spiegelglas

Input: Category=Lowboard | Old="TV Lowboard Holz Beige Modernes Design Riffeloptik Gold Stauraum" | Color=Beige | Material=Holzwerkstoff
Output: Lowboard VALENCIA Beige / Gold – Riffeloptik mit Stauraum

Input: Category=Esstisch | Old="Italienischer Designer-Esstisch aus hochwertigem Holz, elegant" | Color=Beige | Material=Holz
Output: Esstisch VERONA Beige – Holztisch im italienischen Design

Input: Category=Ecksofa | Old="Braunes Ecksofa modulare Wohnlandschaft Polsterstoff Holzgestell BD" | Color=Braun | Material=Polsterstoff, Holz
Output: Ecksofa SORRENTO Braun – Modulare Wohnlandschaft, Polsterstoff

Input: Category=Sessel | Old="Beiger Sessel Kapadokya goldfarbene Beine runder Sitz BD" | Color=Beige
Output: Loungesessel KAPADOKYA Beige / Gold – Runder Polstersessel

### OUTPUT REQUIREMENT
Return ONLY the final German product title as a single plain-text line (strictly <= 70 characters). No explanations, no quotes, no markdown."""

FURNITURE_FAMILIES: Dict[str, set] = {
    "sessel": {"sessel", "relaxsessel", "fernsehsessel", "ohrensessel", "clubsessel", "kinosessel", "armlehnensessel", "liegesessel", "reklainer"},
    "sofa": {"sofa", "couch", "ecksofa", "wohnlandschaft", "polstergarnitur", "sofagarnitur", "kinosofa", "schlafsofa", "couchgarnitur", "2-sitzer", "3-sitzer", "4-sitzer"},
    "esstisch": {"esstisch", "essgruppe", "esszimmer-set", "esszimmertisch"},
    "couchtisch": {"couchtisch", "kaffeetisch", "beistelltisch", "wohnzimmertisch", "loungetisch"},
    "stuhl": {"stuhl", "stühle", "esszimmerstuhl", "armlehnstuhl", "schwingstuhl", "barhocker", "polsterstuhl"},
    "bett": {"bett", "boxspringbett", "polsterbett", "doppelbett", "massivholzbett", "etagenbett", "schlafzimmer-set"},
    "schrank": {"schrank", "kleiderschrank", "drehtürenschrank", "schwebetürenschrank", "garderobenschrank", "sideboard", "highboard", "lowboard", "vitrine", "kommode"},
}

def detect_furniture_types(text: str) -> set:
    if not text:
        return set()
    lower = text.lower()
    found = set()
    for fam, kws in FURNITURE_FAMILIES.items():
        for kw in kws:
            if kw in lower:
                found.add(fam)
                break
    return found

def validate_title_type_consistency(original_title: str, generated_title: str) -> bool:
    """
    Guarantees that AI-generated title maintains the exact furniture type of the original title.
    For example: an armchair (Sessel) cannot become a dining table (Esstisch) or a bed (Bett).
    """
    if not original_title or not generated_title:
        return False
    orig_types = detect_furniture_types(original_title)
    gen_types = detect_furniture_types(generated_title)

    # If original title contains recognized furniture types:
    if orig_types:
        # If generated title contains recognized types, at least one must overlap
        if gen_types and not (orig_types & gen_types):
            logger.warning(
                f"[TITLE CONSISTENCY GUARD] Furniture type mismatch rejected: "
                f"original '{original_title}' (types: {orig_types}) vs generated '{generated_title}' (types: {gen_types})"
            )
            return False

    return True

def is_valid_source_title(title: Optional[str]) -> bool:
    """
    Validates that a source title is real, meaningful, and not empty/placeholder.
    """
    if not title:
        return False
    clean = title.strip()
    if len(clean) < 4:
        return False
    lower = clean.lower()
    if lower in ("без названия", "null", "none", "n/a", "undefined", "product", "titel", "title", "-"):
        return False
    if lower.startswith("product ") and clean[8:].strip().isdigit():
        return False
    return True

def _truncate_title_safely(title: str, max_len: int = 70) -> str:
    """
    Safely truncates title to max_len without cutting words in half.
    Strips trailing punctuation.
    """
    if not title:
        return ""
    title = title.strip()
    if len(title) <= max_len:
        return title
    truncated = title[:max_len]
    last_space = truncated.rfind(" ")
    if last_space > max_len // 3:
        truncated = truncated[:last_space]
    return truncated.rstrip(" ,;:-.")

def resolve_openai_key(db: Optional[Session] = None, user: Optional[models.User] = None) -> Optional[str]:
    """
    Resolves an active OpenAI API key from user, environment, or database.
    """
    if user and user.openai_api_key:
        return user.openai_api_key.strip()
    env_key = os.environ.get("OPENAI_API_KEY")
    if env_key and env_key.strip():
        return env_key.strip()
    if db:
        user_with_key = db.query(models.User).filter(
            models.User.openai_api_key.isnot(None),
            models.User.openai_api_key != ""
        ).first()
        if user_with_key and user_with_key.openai_api_key:
            return user_with_key.openai_api_key.strip()
        acc_s = db.query(models.AccountSettings).filter(
            models.AccountSettings.openai_api_key.isnot(None),
            models.AccountSettings.openai_api_key != ""
        ).first()
        if acc_s and acc_s.openai_api_key:
            return acc_s.openai_api_key.strip()
    return None

_BULLET_ATTR_RE = re.compile(r"^(?:Bullet Point|bullet_point_)\s*(\d+)$")
_TITLE_ATTR_KEYS = (
    "Farbe",
    "Grundfarbe",
    "Material",
    "Materialzusammensetzung",
    "Bezug",
    "Breite",
    "Höhe",
    "Tiefe",
    "Länge",
    "Liegefläche",
    "Anzahl Teile",
    "Serie",
    "Lieferumfang",
    "Stil",
    "Form",
    "Besondere Merkmale",
)
_TITLE_ATTR_ORDER = {name.casefold(): idx for idx, name in enumerate(_TITLE_ATTR_KEYS)}


def load_title_context_map(
    db: Optional[Session],
    account_name: str,
    eans: List[str],
) -> Dict[str, Dict[str, Any]]:
    """
    Loads saved Bullet Point 1..5 and key product attributes from ProductAttribute
    for a batch of EANs in a single account-scoped query.
    """
    clean_eans = [str(e).strip() for e in (eans or []) if e and str(e).strip()]
    acc = str(account_name or "").strip().upper()
    if not db or not clean_eans or acc not in ("JV", "XL"):
        return {}

    rows = (
        db.query(
            models.ProductAttribute.product_ean,
            models.ProductAttribute.attribute_name,
            models.ProductAttribute.attribute_value,
        )
        .filter(
            models.ProductAttribute.account_name == acc,
            models.ProductAttribute.product_ean.in_(clean_eans),
        )
        .all()
    )

    per_ean_bullets: Dict[str, Dict[int, str]] = {}
    per_ean_attrs: Dict[str, Dict[str, tuple[str, str]]] = {}

    for row_ean, raw_name, raw_val in rows:
        ean = str(row_ean or "").strip()
        name = str(raw_name or "").strip()
        val = str(raw_val or "").strip()
        if not ean or not name or not val:
            continue
        m_bullet = _BULLET_ATTR_RE.match(name)
        if m_bullet:
            try:
                idx = int(m_bullet.group(1))
                per_ean_bullets.setdefault(ean, {})[idx] = val[:240]
            except ValueError:
                pass
            continue
        key_cf = name.casefold()
        if key_cf in _TITLE_ATTR_ORDER:
            per_ean_attrs.setdefault(ean, {})[key_cf] = (name, val[:180])

    result: Dict[str, Dict[str, Any]] = {}
    for ean in clean_eans:
        bullets_dict = per_ean_bullets.get(ean, {})
        bullets = [bullets_dict[i] for i in sorted(bullets_dict.keys())][:5]
        attrs_raw = per_ean_attrs.get(ean, {})
        attrs = {
            orig_name: orig_val
            for _, (orig_name, orig_val) in sorted(
                attrs_raw.items(), key=lambda pair: _TITLE_ATTR_ORDER[pair[0]]
            )
        }
        if bullets or attrs:
            result[ean] = {"bullet_points": bullets, "attributes": attrs}
    return result


async def generate_single_ai_title(
    api_key: str,
    current_title: str,
    category_name: str = "Möbel",
    max_retries: int = 2,
    bullet_points: Optional[List[str]] = None,
    attributes: Optional[Dict[str, str]] = None,
    description: Optional[str] = None,
    model_preset=None,
) -> Optional[str]:
    """
    Generates a natural German product title up to 70 characters using the configured AI model preset.
    Returns the title string or None on failure.
    """
    if not api_key:
        return None
    from services.ai_model_config import build_chat_completion_kwargs, get_ai_model_preset
    active_preset = model_preset if model_preset is not None else get_ai_model_preset(None)
    
    clean_title = (current_title or "").strip()
    if not is_valid_source_title(clean_title):
        logger.warning(f"Aborting AI title generation for invalid/empty source title: '{clean_title}'")
        return None

    client = get_openai_client(api_key)

    context_lines = [
        f"Category: {category_name or 'Möbel'}",
        f"Old: \"{clean_title}\"",
    ]
    clean_bullets = [str(b).strip() for b in (bullet_points or []) if isinstance(b, str) and str(b).strip()][:5]
    if clean_bullets:
        context_lines.append("Bullet Points:\n- " + "\n- ".join(clean_bullets))
    if attributes:
        attr_parts = [f"{k}: {v}" for k, v in attributes.items() if str(k).strip() and str(v).strip()]
        if attr_parts:
            context_lines.append("Attributes: " + " | ".join(attr_parts[:12]))
    clean_desc = re.sub(r"<[^>]+>", " ", str(description or "")).strip()
    clean_desc = " ".join(clean_desc.split())[:600]
    if clean_desc:
        context_lines.append(f"Description: {clean_desc}")

    prompt = (
        "\n".join(context_lines)
        + "\n\nStrict reminder:\n"
        "- Maximum length is STRICTLY 70 characters (including spaces). Target 50–68 characters.\n"
        "- Keep the exact furniture type/family of the original title.\n"
        "- Use facts, materials, colors, and details from Old, Bullet Points, Attributes, and Description when supplied.\n"
        "- Return ONLY the final German product title as a single plain-text line without quotes or explanation."
    )

    for attempt in range(max_retries):
        try:
            completion_kwargs = build_chat_completion_kwargs(
                active_preset,
                messages=[
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": prompt}
                ],
                max_tokens=80,
                temperature=0.3,
            )
            resp = await client.chat.completions.create(**completion_kwargs)
            content = (resp.choices[0].message.content or "").strip().strip('"\'`').strip()
            if len(content) > 70 and attempt == 0 and max_retries > 1:
                logger.warning(f"Generated title exceeded 70 chars ({len(content)}), retrying for concise <= 70 title: '{content}'")
                continue
            cleaned = _truncate_title_safely(content, max_len=70)
            if cleaned and len(cleaned) >= 3 and not cleaned.lower().startswith("entschuldigung"):
                if validate_title_type_consistency(clean_title, cleaned):
                    return cleaned
                else:
                    logger.warning(f"Generated title failed type consistency check: '{cleaned}' vs original '{clean_title}'")
                    continue
            logger.warning(f"Model returned invalid or short title: '{content}'")
        except Exception as ex:
            logger.warning(f"Error calling OpenAI for title generation (attempt {attempt + 1}/{max_retries}): {ex}")
            if attempt < max_retries - 1:
                await asyncio.sleep(0.5)

    return None

async def generate_ai_titles_for_mappings(
    mappings: List[models.ProductMapping],
    db: Session,
    api_key: str,
    cat_names_map: Optional[Dict[str, str]] = None,
    concurrency: int = 15
) -> tuple[Dict[str, str], Dict[str, str]]:
    """
    Concurrently generates AI titles for a batch of ProductMapping models.
    Updates mappings in-place and commits changes to DB.
    Returns (updated_map, errors_map).
    """
    if not mappings or not api_key:
        return {}, {m.product_ean: "No API key" for m in mappings}

    cat_names_map = cat_names_map or {}
    context_by_acc_ean: Dict[tuple[str, str], Dict[str, Any]] = {}
    eans_by_acc: Dict[str, List[str]] = {}
    for pm in mappings:
        acc_val = pm.account_name.value if hasattr(pm.account_name, "value") else str(pm.account_name or "JV")
        eans_by_acc.setdefault(acc_val.upper(), []).append(pm.product_ean)
    for acc_code, acc_eans in eans_by_acc.items():
        for ean_key, ctx_data in load_title_context_map(db, acc_code, acc_eans).items():
            context_by_acc_ean[(acc_code, ean_key)] = ctx_data

    sem = asyncio.Semaphore(concurrency)
    updated_map: Dict[str, str] = {}
    errors_map: Dict[str, str] = {}

    async def worker(pm: models.ProductMapping):
        ean = pm.product_ean
        title = pm.product_name or ""
        cat_name = cat_names_map.get(str(pm.category_id), "") or "Möbel"
        acc_val = (pm.account_name.value if hasattr(pm.account_name, "value") else str(pm.account_name or "JV")).upper()
        ctx_data = context_by_acc_ean.get((acc_val, ean), {})
        async with sem:
            res = await generate_single_ai_title(
                api_key,
                title,
                category_name=cat_name,
                bullet_points=ctx_data.get("bullet_points"),
                attributes=ctx_data.get("attributes"),
            )
            if res:
                updated_map[ean] = res
            else:
                errors_map[ean] = "Failed to generate title"

    await asyncio.gather(*(worker(m) for m in mappings))

    if updated_map:
        import datetime
        now = datetime.datetime.utcnow()
        for pm in mappings:
            if pm.product_ean in updated_map:
                orig_cat = pm.category_id
                orig_st = pm.status
                pm.product_name = updated_map[pm.product_ean]
                pm.has_ai_title = True
                pm.last_synced_at = now
                # Safety guard: ensure category_id is never lost
                if orig_cat and not pm.category_id:
                    pm.category_id = orig_cat
                if orig_st and orig_st in ("Ready", "Need Attributes", "Error"):
                    pm.status = orig_st
        db.commit()

    return updated_map, errors_map
