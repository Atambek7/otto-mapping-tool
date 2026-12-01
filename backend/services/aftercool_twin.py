import logging
import asyncio
from typing import Dict, Optional, Tuple, Any, List
import time
import re
import httpx

from routers.aftercool import get_aftercool_session, AFTERCOOL_BASE_URL

logger = logging.getLogger("aftercool_twin")

_FACTORY_MAP_CACHE: Dict[str, Any] = {}
_FACTORY_MAP_TIMESTAMP: float = 0.0
FACTORY_MAP_TTL: float = 120.0  # 2 minutes cache TTL

_FACTORY_ITEMS_CACHE: Dict[str, Tuple[float, Dict[str, str]]] = {}
_FACTORY_EAN_TO_NAME_CACHE: Dict[str, Tuple[float, Dict[str, str]]] = {}
_FACTORY_PRODUCT_INDEX_CACHE: Dict[str, Tuple[float, Dict[str, List[Dict[str, Any]]], Dict[str, Dict[str, Any]]]] = {}
FACTORY_ITEMS_TTL: float = 180.0  # 3 minutes items cache TTL


def _normalize_price(val: Any) -> Optional[str]:
    if val is None or val == "":
        return None
    clean = (
        str(val)
        .replace("€", "")
        .replace("EUR", "")
        .replace("eur", "")
        .replace(" ", "")
        .replace(",", ".")
        .strip()
    )
    try:
        num = float(clean)
        if num <= 0:
            return None
        return f"{num:.2f}"
    except (ValueError, TypeError):
        return None


def _normalize_image_key(url: Optional[str]) -> Optional[str]:
    if not url:
        return None
    clean = str(url).split("?", 1)[0].strip().rstrip("/")
    if not clean:
        return None
    return clean.rsplit("/", 1)[-1].lower() or None


def _normalize_name(name: str) -> str:
    if not name:
        return ""
    return re.sub(r"\s+", " ", name.strip().lower())


def _normalize_title(title: str) -> str:
    if not title:
        return ""
    # Lowercase, trim extra whitespace and common punctuation
    t = title.strip().lower()
    t = re.sub(r"\s+", " ", t)
    return t


async def get_factory_pairs(force_refresh: bool = False) -> Tuple[Dict[Any, str], Dict[str, Tuple[str, str, str]]]:
    """
    Returns:
      pair_map: ((factory_name, kind, target_acc) -> target_fid) and normalized fallbacks
      fid_info: (fid -> (factory_name, kind, account))
    """
    global _FACTORY_MAP_CACHE, _FACTORY_MAP_TIMESTAMP
    now = time.time()
    if not force_refresh and (now - _FACTORY_MAP_TIMESTAMP < FACTORY_MAP_TTL):
        if _FACTORY_MAP_CACHE.get("pair_map") and _FACTORY_MAP_CACHE.get("fid_info"):
            return _FACTORY_MAP_CACHE["pair_map"], _FACTORY_MAP_CACHE["fid_info"]

    session = await get_aftercool_session(force_refresh=force_refresh)
    async with httpx.AsyncClient(cookies={"session": session}, timeout=20.0) as client:
        res = await client.get(f"{AFTERCOOL_BASE_URL}/api/factories")
        if res.status_code != 200:
            logger.error("Failed to load factories from Aftercool: HTTP %s", res.status_code)
            if _FACTORY_MAP_CACHE.get("pair_map") and _FACTORY_MAP_CACHE.get("fid_info"):
                return _FACTORY_MAP_CACHE["pair_map"], _FACTORY_MAP_CACHE["fid_info"]
            return {}, {}

        data = res.json()
        factories = data.get("items", []) if isinstance(data, dict) else (data if isinstance(data, list) else [])

    pair_map = {}
    fid_info = {}

    for f in factories:
        fname = f.get("name")
        kind = f.get("kind")
        acc = str(f.get("account") or "").upper().strip()
        fid = str(f.get("id") or "").strip()
        if not fname or not fid:
            continue
        fname_str = str(fname).strip()
        norm_name = _normalize_name(fname_str)
        norm_kind = str(kind).strip().lower() if kind else None

        fid_info[fid] = (fname_str, kind, acc)

        # 1. Exact key: (original_name, original_kind, ACC)
        pair_map[(fname_str, kind, acc)] = fid
        # 2. Normalized key: (norm_name, norm_kind, ACC)
        pair_map[(norm_name, norm_kind, acc)] = fid
        # 3. Account + name fallback (prefer lister if multiple kinds exist)
        fallback_key = (norm_name, acc)
        if fallback_key not in pair_map or norm_kind == "lister":
            pair_map[fallback_key] = fid

    _FACTORY_MAP_CACHE["pair_map"] = pair_map
    _FACTORY_MAP_CACHE["fid_info"] = fid_info
    _FACTORY_MAP_TIMESTAMP = now
    return pair_map, fid_info


async def resolve_target_factory_id(
    source_factory_id: str,
    source_account: str,
    target_account: str,
    force_refresh: bool = False
) -> Optional[str]:
    """
    Finds the twin factory ID in target_account with the same name and kind.
    Automatically re-fetches from Aftercool if not found in current cache.
    """
    sfid = str(source_factory_id).strip()
    tgt_acc = str(target_account).upper().strip()

    pair_map, fid_info = await get_factory_pairs(force_refresh=force_refresh)
    info = fid_info.get(sfid)

    # Auto-refresh on cache miss if source factory unknown
    if not info and not force_refresh:
        logger.info(f"Source factory {sfid} not found in cache, refreshing from Aftercool...")
        pair_map, fid_info = await get_factory_pairs(force_refresh=True)
        info = fid_info.get(sfid)

    if not info:
        logger.warning(f"Source factory {sfid} not found in Aftercool factories list")
        return None

    fname, kind, acc = info
    norm_name = _normalize_name(fname)
    norm_kind = str(kind).strip().lower() if kind else None

    # Priority 1: Exact match (fname, kind, tgt_acc)
    tgt_fid = pair_map.get((fname, kind, tgt_acc))

    # Priority 2: Normalized match (norm_name, norm_kind, tgt_acc)
    if not tgt_fid:
        tgt_fid = pair_map.get((norm_name, norm_kind, tgt_acc))

    # Priority 3: Name match in target account (ignoring kind differences)
    if not tgt_fid:
        tgt_fid = pair_map.get((norm_name, tgt_acc))

    # Auto-refresh on cache miss if target twin not found in cache
    if not tgt_fid and not force_refresh:
        logger.info(f"Target twin for {fname} ({sfid}) in {tgt_acc} not found in cache, refreshing from Aftercool...")
        return await resolve_target_factory_id(source_factory_id, source_account, target_account, force_refresh=True)

    return tgt_fid


async def get_factory_product_map(factory_id: str, account: str, force_refresh: bool = False) -> Dict[str, str]:
    """
    Returns mapping: normalized_name -> ean for all products in the given factory.
    """
    fid = str(factory_id).strip()
    acc = str(account).upper().strip()
    cache_key = f"{acc}:{fid}"
    now = time.time()

    if not force_refresh and cache_key in _FACTORY_ITEMS_CACHE:
        cached_time, cached_data = _FACTORY_ITEMS_CACHE[cache_key]
        if now - cached_time < FACTORY_ITEMS_TTL:
            return cached_data

    from services.aftercool_service import iter_products

    name_to_ean = {}
    ean_to_name = {}
    by_name: Dict[str, List[Dict[str, Any]]] = {}
    by_ean: Dict[str, Dict[str, Any]] = {}
    # Do not cache a partial name map when a later page fails.
    async for page in iter_products(fid, account=acc, dataset="lister", page_size=500):
        for product in page:
            if product.name:
                norm_name = _normalize_title(product.name)
                name_to_ean[norm_name] = product.ean
                if product.ean:
                    ean_to_name[product.ean] = product.name
                    entry = {
                        "ean": product.ean,
                        "name": product.name,
                        "price": _normalize_price(
                            getattr(product, "price_af", None) or getattr(product, "price", None)
                        ),
                        "image_key": _normalize_image_key(getattr(product, "image_url", None)),
                    }
                    by_name.setdefault(norm_name, []).append(entry)
                    by_ean[product.ean] = entry

    _FACTORY_ITEMS_CACHE[cache_key] = (now, name_to_ean)
    _FACTORY_EAN_TO_NAME_CACHE[cache_key] = (now, ean_to_name)
    _FACTORY_PRODUCT_INDEX_CACHE[cache_key] = (now, by_name, by_ean)
    return name_to_ean


async def get_factory_product_index(
    factory_id: str, account: str, force_refresh: bool = False
) -> Tuple[Dict[str, List[Dict[str, Any]]], Dict[str, Dict[str, Any]]]:
    """
    Returns (by_name, by_ean) for all products in the given factory:
      - by_name: normalized_name -> list of {ean, name, price, image_key}
      - by_ean: ean -> {ean, name, price, image_key}
    Preserves duplicate-title products so twin matching can disambiguate by price and image.
    """
    fid = str(factory_id).strip()
    acc = str(account).upper().strip()
    cache_key = f"{acc}:{fid}"
    now = time.time()

    if not force_refresh and cache_key in _FACTORY_PRODUCT_INDEX_CACHE:
        cached_time, by_name, by_ean = _FACTORY_PRODUCT_INDEX_CACHE[cache_key]
        if now - cached_time < FACTORY_ITEMS_TTL:
            return by_name, by_ean

    await get_factory_product_map(fid, acc, force_refresh=force_refresh)
    cached = _FACTORY_PRODUCT_INDEX_CACHE.get(cache_key)
    if cached:
        return cached[1], cached[2]
    return {}, {}


def match_twin_candidate(
    candidates: List[Dict[str, Any]],
    src_price: Optional[str] = None,
    src_image_key: Optional[str] = None,
    used_target_eans: Optional[set] = None,
) -> Optional[str]:
    """
    Selects the exact twin EAN from candidates sharing the same normalized title.
    Disambiguation order:
      1. Single candidate -> immediate match.
      2. Exact (price + image_key) match.
      3. Exact image_key match.
      4. Exact price match (title + price).
      5. First unused candidate if still tied.
    """
    if not candidates:
        return None

    pool = [c for c in candidates if not used_target_eans or c["ean"] not in used_target_eans]
    if not pool:
        pool = candidates

    if len(pool) == 1:
        return pool[0]["ean"]

    norm_price = _normalize_price(src_price)
    norm_img = _normalize_image_key(src_image_key) if src_image_key and "/" in str(src_image_key) else (
        str(src_image_key).lower() if src_image_key else None
    )

    if norm_price and norm_img:
        both = [c for c in pool if c.get("price") == norm_price and c.get("image_key") == norm_img]
        if both:
            return both[0]["ean"]

    if norm_img:
        by_img = [c for c in pool if c.get("image_key") == norm_img]
        if by_img:
            return by_img[0]["ean"]

    if norm_price:
        by_price = [c for c in pool if c.get("price") == norm_price]
        if by_price:
            return by_price[0]["ean"]

    return pool[0]["ean"]


async def get_factory_ean_to_name_map(factory_id: str, account: str, force_refresh: bool = False) -> Dict[str, str]:
    """
    Returns mapping: ean -> original Aftercool product name for all products in the given factory.
    Useful when local DB product_name was edited (manually or via AI) before cross-account twin matching.
    """
    fid = str(factory_id).strip()
    acc = str(account).upper().strip()
    cache_key = f"{acc}:{fid}"
    now = time.time()

    if not force_refresh and cache_key in _FACTORY_EAN_TO_NAME_CACHE:
        cached_time, cached_data = _FACTORY_EAN_TO_NAME_CACHE[cache_key]
        if now - cached_time < FACTORY_ITEMS_TTL:
            return cached_data

    await get_factory_product_map(fid, acc, force_refresh=force_refresh)
    cached = _FACTORY_EAN_TO_NAME_CACHE.get(cache_key)
    return cached[1] if cached else {}


async def resolve_twin_product(
    source_account: str,
    target_account: str,
    source_factory_id: Optional[str],
    source_ean: str,
    source_product_name: Optional[str] = None
) -> Tuple[Optional[str], Optional[str], Optional[str]]:
    """
    Resolves the twin product in the target account.
    Returns: (target_factory_id, target_ean, target_product_name)
    If twin cannot be safely resolved, returns target_ean = None (no dangerous fallback to source_ean).
    """
    src_acc = str(source_account).upper()
    tgt_acc = str(target_account).upper()
    
    if not source_factory_id:
        return None, None, None

    target_fid = await resolve_target_factory_id(source_factory_id, src_acc, tgt_acc)
    if not target_fid:
        return None, None, None

    # Fetch target factory products
    target_name_map = await get_factory_product_map(target_fid, tgt_acc)

    # Determine source product name
    prod_name = source_product_name
    if not prod_name:
        # Fetch from source factory map
        src_name_map = await get_factory_product_map(source_factory_id, src_acc)
        # Invert to find name by ean
        for n, e in src_name_map.items():
            if e == source_ean:
                prod_name = n
                break

    if prod_name:
        norm_name = _normalize_title(prod_name)
        target_ean = target_name_map.get(norm_name)
        if not target_ean:
            # Force refresh target factory product map once in case newly added
            target_name_map = await get_factory_product_map(target_fid, tgt_acc, force_refresh=True)
            target_ean = target_name_map.get(norm_name)
        if target_ean:
            return target_fid, target_ean, prod_name

    # If no title match found, DO NOT fallback to source_ean
    return target_fid, None, prod_name
