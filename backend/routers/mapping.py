import os
import logging
logger = logging.getLogger(__name__)
import datetime
from fastapi import APIRouter, Depends, HTTPException, status, UploadFile, File, Form, Response
from fastapi.responses import StreamingResponse, Response, FileResponse
from sqlalchemy.orm import Session
from sqlalchemy import func
from typing import List, Dict, Any, Optional
from collections import defaultdict
from database import get_db
import models
import auth
from pydantic import BaseModel
import asyncio
from database import SessionLocal
from services.automapper import auto_map_product, predict_category, extract_attributes, format_product_info
from services.okb_sync import sync_product_from_okb
from services.constant_attributes import (
    get_defaults_for_account,
    get_presets_payload,
    get_attributes_for_apply,
    apply_default_attributes
)
from services.brand_guard import validate_brand_safety, sanitize_brand_attributes, prepare_attributes_for_transfer, is_forbidden_warranty_attribute

from services.categories_repo import get_allowed_attribute_names, get_category_by_id
from services.ai_title_generator import (
    resolve_openai_key,
    generate_single_ai_title,
    is_valid_source_title,
    validate_title_type_consistency,
    load_title_context_map,
)
from services.queue_reconciliation import load_observations

def is_same_category(cat1, cat2):
    if not cat1 or not cat2:
        return False
    if str(cat1).strip() == str(cat2).strip():
        return True
    c1 = get_category_by_id(cat1)
    c2 = get_category_by_id(cat2)
    id1 = str(c1.get("categoryId")) if c1 else str(cat1)
    id2 = str(c2.get("categoryId")) if c2 else str(cat2)
    return id1 == id2

def ensure_default_attributes(db: Session, ean: str, account: str, category_id: str = None, attrs_map: dict = None):
    defaults = get_defaults_for_account(account)
    if not category_id:
        pm = db.query(models.ProductMapping).filter(
            models.ProductMapping.product_ean == ean,
            models.ProductMapping.account_name == account
        ).first()
        if pm:
            category_id = pm.category_id

    allowed = get_allowed_attribute_names(category_id) if category_id else None

    if attrs_map is not None:
        existing_map = {k.strip().lower(): v for k, v in attrs_map.items()}
    else:
        existing = db.query(models.ProductAttribute).filter(
            models.ProductAttribute.product_ean == ean,
            models.ProductAttribute.account_name == account
        ).all()
        existing_map = {a.attribute_name.strip().lower(): a for a in existing}

    for k, v in defaults.items():
        if is_forbidden_warranty_attribute(k):
            continue
        if allowed is not None and k not in allowed:
            continue
        k_lower = k.strip().lower()
        if k_lower not in existing_map:
            new_attr = models.ProductAttribute(product_ean=ean, account_name=account, attribute_name=k, attribute_value=v)
            db.add(new_attr)
            if attrs_map is not None:
                attrs_map[k] = new_attr
            existing_map[k_lower] = new_attr
        elif not str(existing_map[k_lower].attribute_value).strip():
            existing_map[k_lower].attribute_value = v

def _sync_unfinished_queue_category(db: Session, ean: str, account: Any, new_cat_id: str) -> None:
    """Keep pending/failed Drip Feed queue items aligned with the updated mapping category."""
    db.query(models.PublishQueueItem).filter(
        models.PublishQueueItem.product_ean == ean,
        models.PublishQueueItem.account_name == account,
        models.PublishQueueItem.status.in_([
            models.QueueItemStatus.PENDING,
            models.QueueItemStatus.FAILED,
        ]),
    ).update({"category_id": str(new_cat_id).strip()}, synchronize_session=False)


def migrate_product_attributes_for_new_category(
    db: Session,
    ean: str,
    account: str,
    old_cat_id: Optional[str],
    new_cat_id: Optional[str],
    db_mapping: Optional[models.ProductMapping] = None
) -> None:
    """
    Intelligently migrates attributes when a product's category is changed:
    - Preserves all existing attributes compatible with the new category's schema.
    - Only deletes obsolete/unsupported attributes that do not belong to the new schema.
    - Ensures standard category default attributes are applied.
    - Re-validates mapping status (Ready vs Need Attributes).
    """
    if not ean or not account:
        return

    clean_ean = ean.strip()
    if not db_mapping:
        db_mapping = db.query(models.ProductMapping).filter(
            models.ProductMapping.product_ean == clean_ean,
            models.ProductMapping.account_name == account
        ).first()

    if not db_mapping:
        return

    # If new_cat_id is empty or unset, clear mapping category
    if not new_cat_id:
        db_mapping.category_id = None
        db_mapping.status = "Not Mapped"
        return

    clean_new_cat = str(new_cat_id).strip()
    
    # Check if category actually changed
    old_cat = str(old_cat_id or "").strip()
    if old_cat and is_same_category(old_cat, clean_new_cat):
        return

    # Fetch existing attributes from DB
    existing_attrs = db.query(models.ProductAttribute).filter(
        models.ProductAttribute.product_ean == clean_ean,
        models.ProductAttribute.account_name == account
    ).all()

    allowed_names = get_allowed_attribute_names(clean_new_cat)
    surviving_attrs_dict = {}

    if allowed_names is not None:
        # Case-insensitive lookup map of allowed attributes for new category
        allowed_lower = {a.lower(): a for a in allowed_names}
        
        # Universal attributes that must always be preserved
        for u in ("marke", "farbe", "material", "lieferzeit", "zolltarifnummer"):
            if u not in allowed_lower:
                allowed_lower[u] = u.capitalize()

        for a in existing_attrs:
            k = (a.attribute_name or "").strip()
            k_lower = k.lower()
            if k_lower in allowed_lower:
                # Valid in new category schema: keep it!
                canonical_name = allowed_lower[k_lower]
                if a.attribute_name != canonical_name:
                    a.attribute_name = canonical_name
                surviving_attrs_dict[canonical_name] = a.attribute_value
            else:
                # Obsolete / incompatible with new category: delete from DB
                db.delete(a)
    else:
        # If allowed_names is None (unknown/custom category), preserve existing attributes safely
        surviving_attrs_dict = {a.attribute_name: a.attribute_value for a in existing_attrs}

    # Clean up ai_attributes list in mapping: only keep flags for surviving attributes
    if db_mapping.ai_attributes:
        db_mapping.ai_attributes = [
            attr for attr in db_mapping.ai_attributes 
            if attr in surviving_attrs_dict
        ]

    db_mapping.category_id = clean_new_cat

    # Ensure default constants for the new category (e.g. Marke, Lieferzeit, etc.)
    ensure_default_attributes(db, clean_ean, account, category_id=clean_new_cat)

    # Re-fetch surviving attributes including defaults to calculate validation status
    db.flush()
    refreshed_attrs = db.query(models.ProductAttribute).filter(
        models.ProductAttribute.product_ean == clean_ean,
        models.ProductAttribute.account_name == account
    ).all()
    attr_map = {a.attribute_name: a.attribute_value for a in refreshed_attrs}

    from services.validator import validate_product, get_missing_required_attributes
    errors = validate_product(clean_ean, clean_new_cat, attr_map, product_name=db_mapping.product_name or "")
    db_mapping.missing_attributes = get_missing_required_attributes(clean_new_cat, attr_map)
    if (db_mapping.status or "").lower() == "published":
        db_mapping.needs_republish = True
    elif not errors:
        db_mapping.status = "Ready"
        db_mapping.last_error = None
    else:
        db_mapping.status = "Need Attributes"

    # Keep unfinished Drip Feed queue rows aligned with the new category
    _sync_unfinished_queue_category(db, clean_ean, account, clean_new_cat)

import openai

router = APIRouter(
    prefix="/mapping",
    tags=["mapping"],
)

# ====== Pydantic schemas ======

class CategoryMappingBase(BaseModel):
    product_ean: str
    factory_id: str
    account: Optional[str] = None
    category_id: str

class CategoryMappingBulk(BaseModel):
    product_eans: List[str]
    factory_id: str
    account: Optional[str] = None
    category_id: str

class BulkDeleteRequest(BaseModel):
    product_eans: List[str]
    account: Optional[str] = None
    factory_id: Optional[str] = None

class AttributeMappingBase(BaseModel):
    product_ean: str
    account: Optional[str] = None
    factory_id: Optional[str] = None
    attributes: Dict[str, str]
    ai_attributes: Optional[List[str]] = None

class AttributeMappingBulk(BaseModel):
    product_eans: List[str]
    account: Optional[str] = None
    factory_id: Optional[str] = None
    attributes: Dict[str, str] = {}
    ai_attributes: Optional[List[str]] = None
    price: Optional[str] = None

class ApplyDefaultsRequest(BaseModel):
    product_eans: List[str]
    account: Optional[str] = None
    factory_id: Optional[str] = None
    target_group: Optional[str] = "Erwachsene ; Jugendliche"
    design: Optional[str] = None
    overwrite_existing: bool = False

class TransferAccountRequest(BaseModel):
    source_account: models.AccountType = models.AccountType.JV
    target_account: models.AccountType = models.AccountType.XL
    factory_id: Optional[str] = None
    target_factory_id: Optional[str] = None
    product_eans: Optional[List[str]] = None
    only_ready: bool = False
    copy_categories: bool = True
    copy_attributes: bool = True

# ====== Routes ======

class BulkExportRequest(BaseModel):
    factory_ids: List[str]
    account: Optional[str] = None

@router.post("/bulk/export")
async def bulk_export(format: str, req: BulkExportRequest, db: Session = Depends(get_db)):
    from fastapi.responses import StreamingResponse
    import json
    import pandas as pd
    import io
    import sqlite3
    import tempfile
    import os

    if not req.factory_ids:
        raise HTTPException(status_code=400, detail="No factory IDs provided")
    
    from services.factory_exclusions import is_protected_factory, resolve_account_scope
    protected_ids = [fid for fid in req.factory_ids if is_protected_factory(fid)]
    if not req.account and protected_ids:
        resolve_account_scope(db, req.account, protected_ids[0])
    target_account = resolve_account_scope(db, req.account)
    mappings = db.query(models.ProductMapping).filter(
        models.ProductMapping.factory_id.in_(req.factory_ids),
        models.ProductMapping.account_name == target_account
    ).all()
    from services.factory_exclusions import filter_factory_mappings
    visible_mappings = []
    for selected_factory_id in req.factory_ids:
        visible_mappings.extend(filter_factory_mappings(
            db, selected_factory_id, [m for m in mappings if m.factory_id == selected_factory_id]
        ))
    mappings = visible_mappings
    
    if format == "json":
        data = [m.__dict__ for m in mappings]
        for d in data:
            d.pop("_sa_instance_state", None)
        json_bytes = json.dumps(data, indent=2, ensure_ascii=False).encode('utf-8')
        response = StreamingResponse(iter([json_bytes]), media_type="application/json")
        response.headers["Content-Disposition"] = "attachment; filename=bulk_export.json"
        return response

    elif format == "csv":
        data = []
        for m in mappings:
            data.append({
                "EAN": f'="{m.product_ean}"',
                "Factory": m.factory_id,
                "Category_ID": m.category_id or "",
                "Status": m.status,
                "Errors": getattr(m, "validation_errors", "") or ""
            })
        df = pd.DataFrame(data)
        stream = io.StringIO()
        df.to_csv(stream, index=False, sep=";")
        csv_bytes = "\ufeff".encode("utf-8") + stream.getvalue().encode("utf-8")
        response = StreamingResponse(iter([csv_bytes]), media_type="text/csv; charset=utf-8")
        response.headers["Content-Disposition"] = "attachment; filename=bulk_export.csv"
        return response

    elif format == "db":
        from services.roma_db import build_roma_sqlite_db
        items = []
        for m in mappings:
            items.append({
                "ean": m.product_ean,
                "old_prod_ref": m.product_ean,
                "sku": m.product_ean,
                "collection": m.factory_id,
                "category_id": m.category_id,
                "price_otto": m.price,
                "price_af": m.price_af or m.price,
                "title": m.product_name,
                "pic_main": m.image_url
            })
        target_account = mappings[0].account_name if mappings else "JV"
        path = await build_roma_sqlite_db(items, account=target_account)
        try:
            with open(path, "rb") as f:
                content = f.read()
        finally:
            if os.path.exists(path):
                os.remove(path)
        return Response(
            content=content, 
            media_type="application/x-sqlite3", 
            headers={"Content-Disposition": f"attachment; filename=NEW_BATCH_{target_account}.db"}
        )
        
    raise HTTPException(status_code=400, detail="Invalid format")

class ExportDbRequest(BaseModel):
    product_eans: List[str] = []

@router.api_route("/export-db/{factory_id}", methods=["GET", "POST"])
async def export_factory_db(
    factory_id: str, 
    account: str = None,
    factory_name: str = "",
    req: ExportDbRequest = None,
    db: Session = Depends(get_db)
):
    from services.roma_db import build_roma_sqlite_db
    from services.factory_exclusions import filter_factory_mappings, require_factory_eans_allowed, resolve_account_scope
    account = resolve_account_scope(db, account, factory_id, req.product_eans if req else ())
    if req and req.product_eans:
        require_factory_eans_allowed(db, account, factory_id, req.product_eans)
    query = db.query(models.ProductMapping).filter(
        models.ProductMapping.factory_id == factory_id,
        models.ProductMapping.account_name == account
    )
    if req and req.product_eans:
        query = query.filter(models.ProductMapping.product_ean.in_(req.product_eans))

    mappings = filter_factory_mappings(db, factory_id, query.all())
    if not mappings:
        from routers.aftercool import force_sync_metadata
        try:
            await force_sync_metadata(factory_id=factory_id, account=account, dataset="lister", db=db)
            query = db.query(models.ProductMapping).filter(
                models.ProductMapping.factory_id == factory_id,
                models.ProductMapping.account_name == account
            )
            if req and req.product_eans:
                query = query.filter(models.ProductMapping.product_ean.in_(req.product_eans))
            mappings = filter_factory_mappings(db, factory_id, query.all())
        except Exception as e:
            print(f"Auto-sync metadata for export-db failed: {e}")

    target_name = factory_name or factory_id
    items = []
    for m in mappings:
        items.append({
            "ean": m.product_ean,
            "product": m.product_name,
            "title": m.product_name,
            "price_otto": m.price,
            "price_af": m.price_af,
            "price": m.price or m.price_af,
            "collection": target_name,
            "category_id": m.category_id,
            "pic_main": m.image_url
        })
    path = await build_roma_sqlite_db(items, account=account, factory_name=target_name)
    try:
        with open(path, "rb") as f:
            content = f.read()
    finally:
        if os.path.exists(path):
            os.remove(path)
    safe_name = "".join(c for c in target_name if c.isalnum() or c in ("_", "-"))
    return Response(
        content=content, 
        media_type="application/x-sqlite3", 
        headers={"Content-Disposition": f"attachment; filename=NEW_BATCH_{account}_{safe_name}.db"}
    )

@router.post("/export-db/start/{factory_id}")
async def start_export_factory_db(
    factory_id: str,
    account: str = None,
    factory_name: str = "",
    req: ExportDbRequest = None,
    db: Session = Depends(get_db)
):
    from tasks import export_factory_db_task
    eans = req.product_eans if req else []
    from services.factory_exclusions import require_factory_eans_allowed, resolve_account_scope
    account = resolve_account_scope(db, account, factory_id, eans)
    if eans:
        require_factory_eans_allowed(db, account, factory_id, eans)
    try:
        task = export_factory_db_task.delay(
            factory_id=str(factory_id),
            account=str(account),
            factory_name=str(factory_name or factory_id),
            product_eans=eans if eans else None
        )
        return {
            "status": "queued",
            "task_id": task.id,
            "message": "Export task started in background"
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to start export task: {e}")

@router.get("/export-db/status/{task_id}")
async def get_export_db_status(task_id: str):
    from celery.result import AsyncResult
    task_result = AsyncResult(task_id)
    response = {
        "task_id": task_id,
        "status": task_result.status,
        "result": task_result.result if task_result.ready() else None
    }
    if task_result.status == "PROGRESS":
        response["progress"] = task_result.info
    elif task_result.status == "FAILURE":
        response["error"] = str(task_result.info)
    return response

@router.get("/export-db/download/{task_id}")
async def download_export_db(task_id: str):
    from celery.result import AsyncResult
    clean_id = "".join(c for c in task_id if c.isalnum() or c in ("-", "_"))
    file_path = os.path.join(os.path.dirname(__file__), "..", "static", "exports", f"{clean_id}.db")
    if not os.path.exists(file_path):
        raise HTTPException(status_code=404, detail="Export file not found or expired")

    filename = "NEW_BATCH_export.db"
    tr = AsyncResult(task_id)
    if tr.ready() and isinstance(tr.result, dict) and tr.result.get("filename"):
        filename = tr.result["filename"]

    return FileResponse(
        path=file_path,
        filename=filename,
        media_type="application/x-sqlite3"
    )

@router.post("/db/import")
async def import_db(
    file: UploadFile = File(...),
    factory_id: str = Form(None),
    account: str = Form(None),
    db: Session = Depends(get_db)
):
    import shutil
    import tempfile
    import sqlite3
    from services.roma_db import import_roma_sqlite_db
    fd, temp_path = tempfile.mkstemp(suffix=".sqlite")
    os.close(fd)
    try:
        with open(temp_path, "wb") as buffer:
            shutil.copyfileobj(file.file, buffer)
        
        # Check whether this DB is Roma's NEW_BATCH or an attributes DB
        conn = sqlite3.connect(temp_path)
        cur = conn.cursor()
        cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='NEW_BATCH'")
        has_new_batch = cur.fetchone() is not None
        conn.close()

        if has_new_batch:
            result = import_roma_sqlite_db(temp_path, factory_id=factory_id, account=account, db=db)
            return result
        else:
            from routers.csv_workflow import process_attribute_import_from_db
            result = process_attribute_import_from_db(temp_path, factory_id=factory_id, db=db, account=account)
            return result
    finally:
        if os.path.exists(temp_path):
            os.remove(temp_path)

class AutoMapProductModel(BaseModel):
    ean: str
    factory_id: Optional[str] = None
    account: Optional[str] = None
    title: str
    description: str = ""
    specifics: str
    gallery_url: str
    picture_urls: str
    category_id: Optional[str] = None

def format_openai_error(e: Exception) -> str:
    """Formats raw OpenAI errors into clean, human-readable explanations."""
    raw = str(e)
    raw_lower = raw.lower()
    
    # 1. Quota / balance exhausted
    if any(q in raw_lower for q in ("insufficient_quota", "credit_balance_exhausted", "no credits remaining", "quota exceeded")):
        return (
            "На вашем балансе OpenAI закончились средства (Quota exceeded). "
            "Пожалуйста, пополните баланс на platform.openai.com или укажите другой API-ключ в Настройках профиля."
        )
    
    # 2. Invalid or revoked key
    if any(k in raw_lower for k in ("invalid_api_key", "incorrect api key", "invalid api key")):
        return "Недействительный OpenAI API-ключ. Проверьте правильность ключа в Настройках профиля."
        
    # 3. Rate limits (RPM / TPM)
    if "rate_limit" in raw_lower or ("429" in raw_lower and "quota" not in raw_lower):
        return "Превышен лимит запросов к OpenAI. Пожалуйста, подождите минуту перед повторной попыткой."
        
    # 4. Model not found / access denied
    if "model_not_found" in raw_lower or "does not have access" in raw_lower:
        return "Выбранная модель OpenAI недоступна для вашего API-ключа."
        
    # 5. Try extracting clean error message if JSON/dict format
    import re
    msg_match = re.search(r"['\"]message['\"]\s*:\s*['\"]([^'\"]+)['\"]", raw)
    if msg_match:
        return f"Ошибка OpenAI: {msg_match.group(1)}"
        
    if hasattr(e, "message") and getattr(e, "message", None):
        return f"Ошибка OpenAI: {e.message}"
        
    return f"Ошибка OpenAI: {raw[:150]}"

class AutoMapBulkRequest(BaseModel):
    factory_id: str
    account: Optional[str] = None
    products: List[AutoMapProductModel]
    only_required: bool = False
    use_vision: bool = False
    target: str = "all"

@router.post("/auto-map")
async def auto_map_bulk(req: AutoMapBulkRequest, current_user: models.User = Depends(auth.get_current_user), db: Session = Depends(get_db)):
    from services.factory_exclusions import require_factory_eans_allowed, lock_and_require_factory_eans_allowed, resolve_account_scope
    request_eans = [p.ean.strip() for p in req.products if p.ean and p.ean.strip()]
    req.account = resolve_account_scope(db, req.account, req.factory_id, request_eans)
    require_factory_eans_allowed(db, req.account, req.factory_id, request_eans)
    custom_api_key = resolve_openai_key(db=db, user=current_user)
    if not custom_api_key:
        raise HTTPException(
            status_code=400, 
            detail="OPENAI_API_KEY_MISSING",
            headers={"x-error-code": "OPENAI_API_KEY_MISSING"}
        )
    
    # 1. Pre-fetch all necessary data to avoid N+1 and concurrent DB locks
    eans = request_eans
    
    existing_mappings = db.query(models.ProductMapping).filter(
        models.ProductMapping.product_ean.in_(eans),
        models.ProductMapping.account_name == req.account
    ).all()
    mapping_dict = {m.product_ean: m for m in existing_mappings}
    
    existing_attrs = db.query(models.ProductAttribute).filter(
        models.ProductAttribute.product_ean.in_(eans),
        models.ProductAttribute.account_name == req.account
    ).all()
    attrs_val_dict = {ean: {} for ean in eans}
    attrs_orm_dict = {ean: {} for ean in eans}
    for a in existing_attrs:
        attrs_val_dict[a.product_ean][a.attribute_name] = a.attribute_value
        attrs_orm_dict[a.product_ean][a.attribute_name] = a

    sem = asyncio.Semaphore(10)
    
    async def process(p: AutoMapProductModel):
        async with sem:
            m = mapping_dict.get(p.ean)
            cat_id = p.category_id or (m.category_id if m else None)
            if cat_id:
                cat_obj = get_category_by_id(cat_id)
                if cat_obj and cat_obj.get("categoryId"):
                    cat_id = str(cat_obj["categoryId"])
            p_attrs = attrs_val_dict.get(p.ean, {})
            
            try:
                return await auto_map_product(
                    p.ean, p.title, p.description, p.specifics, p.gallery_url, p.picture_urls, 
                    req.factory_id, 
                    existing_category_id=cat_id, 
                    existing_attrs_dict=p_attrs, 
                    only_required=req.only_required, 
                    use_vision=req.use_vision, 
                    target=req.target, 
                    custom_api_key=custom_api_key
                )
            except openai.OpenAIError as e:
                raise e
            except Exception as e:
                import traceback
                traceback.print_exc()
                return {
                    "status": "error",
                    "ean": p.ean,
                    "message": str(e),
                    "db_updates": {}
                }
                
    # 2. Run all AI calls concurrently (no DB access inside!)
    try:
        results = await asyncio.gather(*(process(p) for p in req.products))
    except openai.OpenAIError as e:
        raise HTTPException(
            status_code=400,
            detail=format_openai_error(e),
            headers={"x-error-code": "OPENAI_API_ERROR"}
        )
    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail=str(e),
            headers={"x-error-code": "AI_MAPPING_ERROR"}
        )

    # AI calls may take long enough for a manifest apply to complete while
    # they run. Recheck under the same mapping locks immediately before writes.
    lock_and_require_factory_eans_allowed(db, req.account, req.factory_id, request_eans)
    
    # 3. Apply all updates to the DB in one single batch
    for res in results:
        if res.get("status") in ["success", "partial"] and "db_updates" in res:
            ean = res["ean"]
            updates = res["db_updates"]
            if updates.get("category_id") and not get_category_by_id(updates["category_id"]):
                res["status"] = "error"
                res["message"] = "Unknown OTTO category; changes were not applied"
                continue
            
            # Update mapping
            db_mapping = mapping_dict.get(ean)
            if not db_mapping:
                db_mapping = models.ProductMapping(product_ean=ean, factory_id=req.factory_id, account_name=req.account)
                db.add(db_mapping)
                mapping_dict[ean] = db_mapping
            elif req.factory_id and not db_mapping.factory_id:
                db_mapping.factory_id = req.factory_id
                
            new_cat_id = updates.get("category_id")
            if new_cat_id and not get_category_by_id(new_cat_id):
                res["status"] = "error"
                res["message"] = "Unknown OTTO category; changes were not applied"
                continue
            if new_cat_id and db_mapping.category_id and not is_same_category(db_mapping.category_id, new_cat_id):
                migrate_product_attributes_for_new_category(
                    db, ean, req.account, db_mapping.category_id, new_cat_id, db_mapping=db_mapping
                )
                attrs_orm_dict[ean] = {
                    a.attribute_name: a for a in db.query(models.ProductAttribute).filter_by(product_ean=ean, account_name=req.account).all()
                }
            if new_cat_id:
                db_mapping.category_id = new_cat_id
            if updates.get("mapping_status"):
                db_mapping.status = updates.get("mapping_status")
            
            # Ensure standard account defaults are populated for the category
            if new_cat_id:
                ensure_default_attributes(db, ean, req.account, new_cat_id, attrs_map=attrs_orm_dict.setdefault(ean, {}))

            # Sanitize AI-extracted attributes for the target account (enforcing account brand defaults & cleaning foreign tokens)
            raw_attrs_to_save = updates.get("attributes_to_save", {})
            safe_attrs_to_save = sanitize_brand_attributes(req.account, raw_attrs_to_save)

            # Insert or update attributes
            for k, v in safe_attrs_to_save.items():
                if is_forbidden_warranty_attribute(k):
                    continue
                k_clean = str(k).strip()
                v_clean = str(v).strip()
                if not v_clean or v_clean.lower() == "null":
                    continue
                db_attr = attrs_orm_dict.get(ean, {}).get(k_clean)
                if not db_attr:
                    k_lower = k_clean.lower()
                    for ex_k, ex_obj in list(attrs_orm_dict.get(ean, {}).items()):
                        if ex_k.strip().lower() == k_lower:
                            db_attr = ex_obj
                            break
                if db_attr:
                    db_attr.attribute_value = v_clean
                else:
                    new_attr = models.ProductAttribute(product_ean=ean, account_name=req.account, attribute_name=k_clean, attribute_value=v_clean)
                    db.add(new_attr)
                    attrs_orm_dict.setdefault(ean, {})[k_clean] = new_attr

            # Re-validate with defaults included to ensure accurate Ready/Error status
            if new_cat_id:
                from services.validator import validate_product
                all_current = {
                    a.attribute_name: a.attribute_value 
                    for a in db.query(models.ProductAttribute).filter(
                        models.ProductAttribute.product_ean == ean,
                        models.ProductAttribute.account_name == req.account
                    ).all()
                }
                for k, v in safe_attrs_to_save.items():
                    if not is_forbidden_warranty_attribute(k) and v and str(v).strip():
                        all_current[k] = str(v).strip()
                val_errs = validate_product(ean, new_cat_id, all_current)
                db_mapping.status = "Error" if val_errs else "Ready"
                from services.validator import get_missing_required_attributes
                db_mapping.missing_attributes = get_missing_required_attributes(new_cat_id, all_current)
                res["errors"] = val_errs

            # Track AI attributes
            ai_keys = [k for k, v in safe_attrs_to_save.items() if not is_forbidden_warranty_attribute(k) and v and str(v).strip()]
            if ai_keys:
                existing_ai = set(db_mapping.ai_attributes or [])
                existing_ai.update(ai_keys)
                db_mapping.ai_attributes = list(existing_ai)

    try:
        db.commit()
    except Exception as e:
        db.rollback()
        import traceback
        traceback.print_exc()
        raise HTTPException(
            status_code=500,
            detail=f"Database commit error: {str(e)}",
            headers={"x-error-code": "AI_MAPPING_DB_ERROR"}
        )
    
    # Remove db_updates from results before sending to frontend
    for res in results:
        res.pop("db_updates", None)
        
    return {"status": "success", "results": results}

class SyncOkbBulkRequest(BaseModel):
    product_eans: List[str]
    factory_id: str
    account: Optional[str] = None
    products_data: Optional[List[Dict[str, Any]]] = None

@router.post("/sync-okb-bulk")
async def sync_okb_bulk(req: SyncOkbBulkRequest, db: Session = Depends(get_db)):
    from services.factory_exclusions import require_factory_eans_allowed, lock_and_require_factory_eans_allowed, resolve_account_scope
    acc = resolve_account_scope(db, req.account, req.factory_id, req.product_eans)
    require_factory_eans_allowed(db, acc, req.factory_id, req.product_eans)
    row_dict = {}
    if req.products_data:
        for pd in req.products_data:
            if isinstance(pd, dict) and pd.get("ean"):
                row_dict[str(pd["ean"])] = pd.get("row")

    if acc not in ("JV", "XL"):
        raise HTTPException(status_code=400, detail="Account must be JV or XL")

    from services.okb_sync import sync_product_data
    sem = asyncio.Semaphore(5)
    
    async def process(ean: str):
        async with sem:
            row = row_dict.get(str(ean))
            result = await sync_product_data(ean, req.factory_id, acc, row=row)
            await asyncio.sleep(0.1)
            return result
                
    results = await asyncio.gather(*(process(ean) for ean in req.product_eans))

    # The Aftercool calls above are read-only. Revalidate after them and lock
    # mappings before applying their response to local records.
    lock_and_require_factory_eans_allowed(db, acc, req.factory_id, req.product_eans)
    
    # Pre-fetch existing mappings
    eans = [r["ean"] for r in results if r.get("status") in ("success", "partial", "unresolved")]
    existing_mappings = db.query(models.ProductMapping).filter(
        models.ProductMapping.product_ean.in_(eans),
        models.ProductMapping.account_name == acc
    ).with_for_update().all()
    mapping_dict = {m.product_ean: m for m in existing_mappings}
    
    # Fetch existing attributes to avoid duplicates
    existing_attrs = db.query(models.ProductAttribute).filter(
        models.ProductAttribute.product_ean.in_(eans),
        models.ProductAttribute.account_name == acc
    ).all()
    attrs_orm_dict = {ean: {} for ean in eans}
    for a in existing_attrs:
        attrs_orm_dict[a.product_ean][a.attribute_name] = a

    from services.validator import validate_product

    from services.aftercool_service import apply_aftercool_prices

    for res in results:
        if res.get("status") in ("success", "partial", "unresolved"):
            ean = res["ean"]
            cat_id = res.get("category_id")
            attributes = res.get("attributes", {})
            db_mapping = mapping_dict.get(ean)
            if not db_mapping:
                db_mapping = models.ProductMapping(
                    product_ean=ean, factory_id=req.factory_id, account_name=acc
                )
                db.add(db_mapping)
                mapping_dict[ean] = db_mapping

            metadata = res.get("metadata") or {}
            apply_aftercool_prices(db_mapping, metadata.get("price"), metadata.get("price_af"))
            if metadata.get("product_name") and not db_mapping.has_ai_title:
                from services.brand_guard import sanitize_brand_text
                db_mapping.product_name = sanitize_brand_text(acc, metadata["product_name"])
            if metadata.get("image_url"):
                from services.brand_guard import filter_brand_images_sync
                images = filter_brand_images_sync(acc, [metadata["image_url"]])
                if images:
                    db_mapping.image_url = images[0]
            if metadata:
                db_mapping.last_synced_at = datetime.datetime.now(datetime.timezone.utc)
            res["price"] = db_mapping.price
            res["has_manual_price"] = bool(db_mapping.has_manual_price)
            if res.get("status") == "unresolved":
                continue

            category_changed = bool(cat_id and cat_id != db_mapping.category_id)
            if cat_id:
                db_mapping.category_id = cat_id

            from services.okb_sync import clean_dimension_value, DIMENSION_ATTR_NAMES
            
            # Sanitize brand attributes before upserting
            attributes = sanitize_brand_attributes(acc, attributes, ensure_marke=True)

            # Upsert attributes
            for k, v in attributes.items():
                if not str(v).strip() or is_forbidden_warranty_attribute(k):
                    continue
                v_clean = str(v).strip()
                if k in DIMENSION_ATTR_NAMES or any(d in k.lower() for d in ("breite", "höhe", "tiefe", "länge")):
                    v_clean = clean_dimension_value(v_clean)

                db_attr = attrs_orm_dict.get(ean, {}).get(k)
                if db_attr:
                    db_attr.attribute_value = v_clean
                else:
                    new_attr = models.ProductAttribute(product_ean=ean, account_name=acc, attribute_name=k, attribute_value=v_clean)
                    db.add(new_attr)
                    attrs_orm_dict.setdefault(ean, {})[k] = new_attr

            if db_mapping.ai_attributes and attributes:
                synced_keys = set(attributes.keys())
                db_mapping.ai_attributes = [a for a in db_mapping.ai_attributes if a not in synced_keys]
                    
            # Remove attributes from the old schema when the category changes.
            if category_changed:
                allowed = get_allowed_attribute_names(cat_id)
                for key, attr in list(attrs_orm_dict.get(ean, {}).items()):
                    if allowed is not None and key not in allowed and not key.startswith("Bullet Point "):
                        db.delete(attr)
                        del attrs_orm_dict[ean][key]
                _sync_unfinished_queue_category(db, ean, acc, cat_id)
            all_attributes = {k: a.attribute_value for k, a in attrs_orm_dict.get(ean, {}).items()}
            all_attributes.update(attributes)
            errors = validate_product(ean, db_mapping.category_id, all_attributes, product_name=db_mapping.product_name or "")
            db_mapping.missing_attributes = errors
            # Status protection: do not downgrade Published status
            if (db_mapping.status or "").lower() != "published":
                db_mapping.status = "Error" if errors else "Ready"
            res["errors"] = errors
            res["attributes_count"] = len(attributes)
            
    db.commit()
    
    return {"status": "success", "results": results}


@router.post("/predict-category")
async def api_predict_category(req: AutoMapProductModel, current_user: models.User = Depends(auth.get_current_user), db: Session = Depends(get_db)):
    from services.factory_exclusions import resolve_account_scope, require_factory_eans_allowed
    scoped_account = resolve_account_scope(db, req.account, req.factory_id, [req.ean])
    require_factory_eans_allowed(db, scoped_account, req.factory_id, [req.ean])
    custom_key = resolve_openai_key(db=db, user=current_user)
    if not custom_key:
        raise HTTPException(
            status_code=400, 
            detail="OPENAI_API_KEY_MISSING",
            headers={"x-error-code": "OPENAI_API_KEY_MISSING"}
        )
    product_info = format_product_info(req.title, req.description, req.specifics, req.gallery_url, req.picture_urls)
    try:
        category_id = await predict_category(product_info, req.title, custom_api_key=custom_key)
    except openai.OpenAIError as e:
        raise HTTPException(
            status_code=400,
            detail=format_openai_error(e),
            headers={"x-error-code": "OPENAI_API_ERROR"}
        )
    if not category_id or not get_category_by_id(category_id):
        raise HTTPException(status_code=400, detail="Could not resolve a valid OTTO category")
    return {"status": "success", "category_id": category_id}

class ExtractAttributesRequest(AutoMapProductModel):
    category_id: str
    use_vision: bool = False

@router.post("/extract-attributes")
async def api_extract_attributes(req: ExtractAttributesRequest, current_user: models.User = Depends(auth.get_current_user), db: Session = Depends(get_db)):
    from services.factory_exclusions import resolve_account_scope, require_factory_eans_allowed
    scoped_account = resolve_account_scope(db, req.account, req.factory_id, [req.ean])
    require_factory_eans_allowed(db, scoped_account, req.factory_id, [req.ean])
    custom_key = resolve_openai_key(db=db, user=current_user)
    if not custom_key:
        raise HTTPException(
            status_code=400, 
            detail="OPENAI_API_KEY_MISSING",
            headers={"x-error-code": "OPENAI_API_KEY_MISSING"}
        )
    product_info = format_product_info(req.title, req.description, req.specifics, req.gallery_url, req.picture_urls)
    try:
        attributes = await extract_attributes(
            product_info, 
            req.category_id, 
            use_vision=req.use_vision, 
            gallery_url=req.gallery_url, 
            picture_urls=req.picture_urls,
            custom_api_key=custom_key
        )
    except openai.OpenAIError as e:
        raise HTTPException(
            status_code=400,
            detail=format_openai_error(e),
            headers={"x-error-code": "OPENAI_API_ERROR"}
        )
    if attributes is None:
        raise HTTPException(status_code=400, detail="Could not extract attributes")
    return {"status": "success", "attributes": attributes}

@router.post("/category")
async def assign_category(mapping: CategoryMappingBase, db: Session = Depends(get_db)):
    if mapping.category_id and not get_category_by_id(mapping.category_id):
        raise HTTPException(status_code=400, detail="Unknown OTTO category")
    from services.factory_exclusions import resolve_account_scope
    acc = resolve_account_scope(db, mapping.account, mapping.factory_id, [mapping.product_ean])
    mapping.account = acc
    clean_ean = mapping.product_ean.strip()
    from services.factory_exclusions import lock_and_require_factory_eans_allowed
    lock_and_require_factory_eans_allowed(db, acc, mapping.factory_id, [clean_ean])
    db_mapping = db.query(models.ProductMapping).filter(
        models.ProductMapping.product_ean == clean_ean,
        models.ProductMapping.account_name == acc
    ).first()
    
    if db_mapping:
        if db_mapping.category_id != mapping.category_id:
            migrate_product_attributes_for_new_category(
                db, clean_ean, acc, db_mapping.category_id, mapping.category_id, db_mapping=db_mapping
            )
        if mapping.factory_id:
            db_mapping.factory_id = mapping.factory_id
    else:
        db_mapping = models.ProductMapping(
            product_ean=clean_ean,
            factory_id=mapping.factory_id,
            account_name=acc,
            category_id=mapping.category_id,
            status="Need Attributes"
        )
        db.add(db_mapping)
        ensure_default_attributes(db, clean_ean, acc, category_id=mapping.category_id)
        
    db.commit()
    return {"status": "success", "account": acc}

@router.post("/category/bulk")
async def assign_category_bulk(mapping: CategoryMappingBulk, db: Session = Depends(get_db)):
    if mapping.category_id and not get_category_by_id(mapping.category_id):
        raise HTTPException(status_code=400, detail="Unknown OTTO category")
    clean_eans = [e.strip() for e in mapping.product_eans if e and e.strip()]
    from services.factory_exclusions import lock_and_require_factory_eans_allowed, resolve_account_scope
    mapping.account = resolve_account_scope(db, mapping.account, mapping.factory_id, clean_eans)
    lock_and_require_factory_eans_allowed(db, mapping.account, mapping.factory_id, clean_eans)
    for ean in clean_eans:
        db_mapping = db.query(models.ProductMapping).filter(
            models.ProductMapping.product_ean == ean,
            models.ProductMapping.account_name == mapping.account
        ).first()
        if db_mapping:
            if db_mapping.category_id != mapping.category_id:
                migrate_product_attributes_for_new_category(
                    db, ean, mapping.account, db_mapping.category_id, mapping.category_id, db_mapping=db_mapping
                )
            if mapping.factory_id:
                db_mapping.factory_id = mapping.factory_id
        else:
            db_mapping = models.ProductMapping(
                product_ean=ean,
                factory_id=mapping.factory_id,
                account_name=mapping.account,
                category_id=mapping.category_id,
                status="Need Attributes"
            )
            db.add(db_mapping)
            ensure_default_attributes(db, ean, mapping.account, category_id=mapping.category_id)
    db.commit()
    return {"status": "success", "count": len(clean_eans)}

@router.post("/bulk/delete")
async def delete_mapping_bulk(req: BulkDeleteRequest, db: Session = Depends(get_db)):
    clean_eans = [e.strip() for e in req.product_eans if e and e.strip()]
    if not clean_eans:
        return {"status": "success", "deleted": 0}
        
    from services.factory_exclusions import lock_and_require_factory_eans_allowed, resolve_account_scope
    acc = resolve_account_scope(db, req.account, req.factory_id, clean_eans)
    lock_and_require_factory_eans_allowed(db, acc, req.factory_id, clean_eans)
    attr_q = db.query(models.ProductAttribute).filter(
        models.ProductAttribute.product_ean.in_(clean_eans),
        models.ProductAttribute.account_name == acc
    )
    map_q = db.query(models.ProductMapping).filter(
        models.ProductMapping.product_ean.in_(clean_eans),
        models.ProductMapping.account_name == acc
    )

    attr_q.delete(synchronize_session=False)
    deleted_count = map_q.delete(synchronize_session=False)
    
    db.commit()
    return {"status": "success", "deleted": deleted_count, "account": acc}

from services.categories_repo import get_category_by_id, get_categories, get_groups

@router.get("/categories")
def search_categories(q: str = "", sort: str = "asc", letter: str = None, limit: int = 100):
    q_lower = q.lower().strip()
    letter_upper = letter.upper().strip() if letter else None
    results = []
    
    cats = get_categories(sorted_alphabetical=True)
    if sort == "desc":
        cats = list(reversed(cats))
        
    for c in cats:
        name = c.get("name", "")
        group = c.get("category_group", "")
        
        if letter_upper:
            first_char = name[0].upper() if name else ""
            if letter_upper == "#":
                if first_char.isalpha():
                    continue
            elif first_char != letter_upper:
                continue
                
        if q_lower:
            name_l = c.get("_name_lower") or name.lower()
            group_l = c.get("_group_lower") or group.lower()
            if q_lower not in name_l and q_lower not in group_l:
                continue
            
        results.append({
            "id": str(c.get("categoryId")),
            "name": name,
            "group": group,
            "group_id": str(c.get("category_group_id"))
        })
        if len(results) >= limit:
            break
            
    return results

@router.get("/categories/{category_id}")
def get_category(category_id: str):
    cat = get_category_by_id(category_id)
    if not cat:
        raise HTTPException(status_code=404, detail="Category not found")
    return {
        "id": str(cat.get("categoryId")),
        "name": cat.get("name", ""),
        "group": cat.get("category_group", ""),
        "group_id": str(cat.get("category_group_id"))
    }

@router.get("/categories/{category_id}/attributes")
def get_category_attributes(category_id: str, response: Response):
    response.headers["Cache-Control"] = "public, max-age=86400"
    cat = get_category_by_id(category_id)
    if not cat:
        raise HTTPException(status_code=404, detail="Category not found")
    
    group_id = str(cat.get("category_group_id"))
    group_data = get_groups().get(group_id)
    if not group_data:
        return []
    
    # Map OKB attributes to our frontend schema format
    raw_attrs = group_data.get("attributes", {}).get("attributes", [])
    schema = []
    for a in raw_attrs:
        attr_name = a.get("name")
        if is_forbidden_warranty_attribute(attr_name):
            continue
        is_req = (
            a.get("relevance") == "HIGH"
            or (
                "LEGAL" in (a.get("featureRelevance") or [])
                and (
                    attr_name in {"Benutzergewicht maximal", "Trainingsgewicht maximal"}
                    or (attr_name == "Materialzusammensetzung" and group_id in {"2957", "2824", "2136", "2142"})
                )
            )
        )
        # Force Brand to be required based on typical marketplace rules, or rely on 'HIGH'
        # Often 'Marke' is universally required
        if attr_name == "Marke":
            is_req = True
        elif attr_name == "Ausführung":
            is_req = False
            
        options = [v if isinstance(v, str) else v.get("value", str(v)) for v in a.get("allowedValues", [])] if a.get("allowedValues") else None
        if attr_name in {"Holzart", "Holzart Bettgestell"} and not options:
            options = ["Buche", "Kiefer"]

        attr_type = "text"
        if a.get("type") == "FLOAT" or a.get("type") == "INTEGER":
            attr_type = "number"
        elif options:
            attr_type = "select"
            
        schema.append({
            "id": str(a.get("attributeId")),
            "name": a.get("name"),
            "type": attr_type,
            "unit": a.get("unit"),
            "required": is_req,
            "options": options
        })
    for i in range(1, 6):
        schema.append({
            "id": f"bullet_point_{i}",
            "name": f"Bullet Point {i}",
            "type": "text",
            "required": False,
            "options": None
        })
    return schema

@router.get("/product/{product_ean}")
async def get_product_mapping(product_ean: str, account: str = None, db: Session = Depends(get_db)):
    clean_ean = product_ean.strip()
    if not account:
        from services.factory_exclusions import require_factory_eans_allowed
        require_factory_eans_allowed(db, None, None, [clean_ean])
    query = db.query(models.ProductMapping).filter(models.ProductMapping.product_ean == clean_ean)
    mapping = None
    if account:
        mapping = query.filter(models.ProductMapping.account_name == account).first()
    else:
        mapping = query.first()

    if not mapping:
        return {"category_id": None, "category_name": None, "attributes": {}, "ai_attributes": [], "status": "Unmapped", "account": account or "JV", "factory_id": None}

    actual_account = mapping.account_name.value if hasattr(mapping.account_name, "value") else str(mapping.account_name)
    attrs = db.query(models.ProductAttribute).filter(
        models.ProductAttribute.product_ean == clean_ean,
        models.ProductAttribute.account_name == mapping.account_name
    ).all()
    attr_dict = {a.attribute_name: a.attribute_value for a in attrs}

    cat = get_category_by_id(mapping.category_id)
    cat_name = cat.get("name", mapping.category_id) if cat else mapping.category_id

    from services.aftercool_service import parse_price
    clean_p = parse_price(mapping.price)
    clean_p_af = parse_price(mapping.price_af)
    clean_p_name = mapping.product_name if (mapping.product_name and mapping.product_name.strip() not in ("Без названия", "None", "null")) else None

    return {
        "category_id": mapping.category_id,
        "category_name": cat_name,
        "attributes": attr_dict,
        "ai_attributes": mapping.ai_attributes or [],
        "missing_attributes": mapping.missing_attributes or [],
        "last_error": mapping.last_error,
        "status": mapping.status,
        "account": actual_account,
        "product_name": clean_p_name,
        "price": str(clean_p) if clean_p is not None else str(clean_p_af) if clean_p_af is not None and not mapping.has_manual_price else None,
        "price_af": str(clean_p_af) if clean_p_af is not None else None,
        "has_manual_price": bool(mapping.has_manual_price),
        "factory_id": mapping.factory_id,
    }

@router.get("/factory/{factory_id}")
async def get_factory_mappings(factory_id: str, account: str = None, db: Session = Depends(get_db)):
    actual_account = account.upper() if account else None
    from services.factory_exclusions import PROTECTED_FACTORY_PAIRS, excluded_eans
    if actual_account is None and any(factory_id in (excluded, source) for _acc, excluded, source in PROTECTED_FACTORY_PAIRS):
        raise HTTPException(status_code=400, detail={"code": "ACCOUNT_CONTEXT_REQUIRED", "message": "Укажите аккаунт для защищённой фабрики."})
    mapping_cols = (
        models.ProductMapping.product_ean,
        models.ProductMapping.category_id,
        models.ProductMapping.status,
        models.ProductMapping.needs_republish,
        models.ProductMapping.published_at,
        models.ProductMapping.product_name,
        models.ProductMapping.price,
        models.ProductMapping.price_af,
        models.ProductMapping.has_manual_price,
        models.ProductMapping.otto_price_synced_value,
        models.ProductMapping.missing_attributes,
        models.ProductMapping.last_error,
        models.ProductMapping.has_ai_title,
    )
    query = db.query(*mapping_cols).filter(models.ProductMapping.factory_id == factory_id)
    if actual_account:
        query = query.filter(models.ProductMapping.account_name == actual_account)
    mappings = list(query.all())

    # Include mappings whose EAN belongs to this factory in Aftercool even if their DB row
    # still references an older factory_id (keeps the factory table 100% aligned with Drip Feed).
    if actual_account and factory_id and factory_id.strip().upper() not in ("ALL", "ALL_FACTORIES"):
        try:
            from routers.publish_pipeline import get_authoritative_factory_eans
            auth_res = await get_authoritative_factory_eans(factory_id=factory_id, account=actual_account)
            if auth_res.status == "ok" and auth_res.eans:
                seen_eans = {m.product_ean for m in mappings if m.product_ean}
                missing_eans = [e for e in auth_res.eans if e not in seen_eans]
                if missing_eans:
                    extra_mappings = db.query(*mapping_cols).filter(
                        models.ProductMapping.account_name == actual_account,
                        models.ProductMapping.product_ean.in_(missing_eans),
                    ).all()
                    mappings.extend(extra_mappings)
        except Exception as exc:
            logger.warning("Could not merge authoritative Aftercool EAN mappings for %s:%s: %s", actual_account, factory_id, exc)

    excluded = excluded_eans(db, actual_account or "", factory_id)
    if excluded:
        mappings = [m for m in mappings if m.product_ean not in excluded]
    result = {}

    # Project a confirmed remote product record separately from the original
    # submission error. Check only the latest failed queue item per EAN for this
    # account and factory, and never make a live OTTO request from this endpoint.
    observations_by_ean = {}
    mapping_eans = {m.product_ean for m in mappings if m.product_ean}
    if actual_account and mapping_eans:
        latest_failed_ids = (
            db.query(func.max(models.PublishQueueItem.id).label("item_id"))
            .join(models.PublishPlan, models.PublishQueueItem.plan_id == models.PublishPlan.id)
            .filter(
                models.PublishPlan.factory_id == factory_id,
                models.PublishPlan.account_name == actual_account,
                models.PublishQueueItem.account_name == actual_account,
                models.PublishQueueItem.status == models.QueueItemStatus.FAILED,
            )
            .group_by(models.PublishQueueItem.product_ean)
            .subquery()
        )
        latest_failed_items = [
            item
            for item in (
                db.query(models.PublishQueueItem)
                .join(latest_failed_ids, models.PublishQueueItem.id == latest_failed_ids.c.item_id)
                .all()
            )
            if item.product_ean in mapping_eans
        ]
        if latest_failed_items:
            observations = load_observations(actual_account, latest_failed_items)
            observations_by_ean = {
                item.product_ean: observations[item.id]
                for item in latest_failed_items
                if item.id in observations
            }
    
    def _clean_price_val(v):
        if not v:
            return None
        c = str(v).replace("€", "").replace("EUR", "").replace("eur", "").replace(" ", "").replace(",", ".").strip()
        try:
            f = float(c)
            if f > 0.0001:
                return str(int(f)) if f.is_integer() else f"{f:.2f}"
        except (ValueError, TypeError):
            pass
        return None

    for m in mappings:
        # Get category name
        cat = get_category_by_id(m.category_id)
        cat_name = cat.get("name", m.category_id) if cat else m.category_id
        clean_p = _clean_price_val(m.price)
        clean_p_af = _clean_price_val(m.price_af)
        clean_p_name = m.product_name if (m.product_name and m.product_name.strip() not in ("Без названия", "None", "null")) else None
        has_ai = bool(m.has_ai_title or (clean_p_name and len(clean_p_name) <= 70 and (account or "JV").upper() == "XL"))
        # Strict consistency: an item without a category cannot be "Need Attributes" or "Ready"
        display_status = m.status or "Not Mapped"
        if (not m.category_id or str(m.category_id).strip() in ("", "0", "None")) and display_status.lower() in ("need attributes", "need_attributes", "partial", "ready"):
            display_status = "Not Mapped"

        from services.otto_price_push_service import is_price_pending_otto_push

        result[m.product_ean] = {
            "category_id": m.category_id,
            "category_name": cat_name,
            "status": display_status,
            "needs_republish": bool(m.needs_republish),
            "published_at": m.published_at.isoformat() if m.published_at else None,
            "product_name": clean_p_name,
            "price": clean_p or clean_p_af,
            "price_af": clean_p_af,
            "has_manual_price": bool(m.has_manual_price),
            "otto_price_synced_value": m.otto_price_synced_value,
            "price_pending_otto_push": is_price_pending_otto_push(
                m.has_manual_price, m.price, m.otto_price_synced_value
            ),
            "missing_attributes": m.missing_attributes or [],
            "last_error": m.last_error,
            "has_ai_title": has_ai,
            "otto_product_exists": m.product_ean in observations_by_ean,
            "otto_checked_at": observations_by_ean.get(m.product_ean, {}).get("checked_at")
        }
    return result


@router.get("/factory-exclusions")
def get_factory_exclusions(
    account: str,
    factory_id: str,
    current_user: models.User = Depends(auth.get_current_user),
    db: Session = Depends(get_db),
):
    """Return the durable exclusion policy for one authenticated factory scope."""
    account = str(account or "").upper().strip()
    factory_id = str(factory_id or "").strip()
    rows = db.query(models.FactoryProductExclusion).filter_by(
        account_name=account, excluded_factory_id=factory_id, is_active=True,
    ).order_by(models.FactoryProductExclusion.product_ean).all()
    from services.factory_exclusions import manifest_hash
    eans = [row.product_ean for row in rows]
    sources = sorted({row.source_factory_id for row in rows})
    return {
        "account": account,
        "factory_id": factory_id,
        "source_factory_ids": sources,
        "excluded_eans": eans,
        "count": len(eans),
        "version": manifest_hash(eans),
    }

@router.get("/factory/{factory_id}/processing-status")
async def get_factory_processing_status(
    factory_id: str,
    account: Optional[str] = None,
    since: Optional[str] = None,
    db: Session = Depends(get_db)
):
    """
    Lightweight incremental status polling endpoint.
    Returns only mappings modified since `since` (ISO datetime string).
    If `since` is omitted or invalid, returns all mappings for the factory with only status-relevant fields.
    """
    from services.factory_exclusions import PROTECTED_FACTORY_PAIRS, excluded_eans
    if not account and any(factory_id in (excluded, source) for _acc, excluded, source in PROTECTED_FACTORY_PAIRS):
        raise HTTPException(status_code=400, detail={"code": "ACCOUNT_CONTEXT_REQUIRED", "message": "Укажите аккаунт для защищённой фабрики."})

    now_dt = datetime.datetime.now(datetime.timezone.utc)
    server_time = now_dt.isoformat()

    query = db.query(models.ProductMapping).filter(models.ProductMapping.factory_id == factory_id)
    if account:
        query = query.filter(models.ProductMapping.account_name == account.upper())

    if since:
        try:
            cleaned_since = since.strip().replace("Z", "+00:00")
            since_dt = datetime.datetime.fromisoformat(cleaned_since)
            if since_dt.tzinfo is None:
                since_dt = since_dt.replace(tzinfo=datetime.timezone.utc)
            query = query.filter(models.ProductMapping.updated_at >= since_dt)
        except Exception as e:
            logger.warning(f"Could not parse 'since' datetime parameter '{since}': {e}")

    mappings = query.with_entities(
        models.ProductMapping.product_ean,
        models.ProductMapping.category_id,
        models.ProductMapping.status,
        models.ProductMapping.published_at,
        models.ProductMapping.last_error,
        models.ProductMapping.missing_attributes
    ).all()
    if account:
        blocked = excluded_eans(db, account, factory_id)
        mappings = [row for row in mappings if row[0] not in blocked]

    changed = []
    for row in mappings:
        ean, cat_id, st, pub_at, last_err, missing_attrs = row
        cat = get_category_by_id(cat_id) if cat_id else None
        cat_name = cat.get("name", cat_id) if cat else cat_id
        changed.append({
            "ean": ean,
            "category_id": cat_id,
            "category_name": cat_name,
            "status": st,
            "published_at": pub_at.isoformat() if pub_at else None,
            "last_error": last_err,
            "missing_attributes": missing_attrs or []
        })

    return {
        "server_time": server_time,
        "changed": changed
    }

class ProductDetailsUpdate(BaseModel):
    product_ean: str
    factory_id: Optional[str] = None
    account: Optional[str] = None
    product_name: Optional[str] = None
    price: Optional[str] = None

@router.post("/product-details")
async def update_product_details(req: ProductDetailsUpdate, db: Session = Depends(get_db)):
    clean_ean = req.product_ean.strip()
    if not clean_ean:
        raise HTTPException(status_code=400, detail="product_ean is required")
    from services.factory_exclusions import lock_and_require_factory_eans_allowed, resolve_account_scope
    acc = resolve_account_scope(db, req.account, req.factory_id, [clean_ean])

    db_mapping = db.query(models.ProductMapping).filter(
        models.ProductMapping.product_ean == clean_ean,
        models.ProductMapping.account_name == acc
    ).first()

    canonical_factory_id = db_mapping.factory_id if db_mapping else None
    lock_and_require_factory_eans_allowed(db, acc, req.factory_id or canonical_factory_id, [clean_ean])

    if not db_mapping:
        # Strict protection: If creating mapping for XL, inherit category & status from JV if present
        inherited_cat_id = None
        inherited_status = "Not Mapped"
        if acc == "XL":
            jv_m = db.query(models.ProductMapping).filter(
                models.ProductMapping.product_ean == clean_ean,
                models.ProductMapping.account_name == "JV"
            ).first()
            if jv_m and jv_m.category_id:
                inherited_cat_id = jv_m.category_id
                inherited_status = jv_m.status or "Need Attributes"

        db_mapping = models.ProductMapping(
            product_ean=clean_ean,
            account_name=acc,
            factory_id=req.factory_id,
            category_id=inherited_cat_id,
            status=inherited_status
        )
        db.add(db_mapping)
    elif req.factory_id and not db_mapping.factory_id:
        db_mapping.factory_id = req.factory_id

    updated_fields = []
    if req.product_name is not None:
        clean_name = req.product_name.strip()
        if not clean_name:
            raise HTTPException(status_code=400, detail="Название товара не может быть пустым")
        if db_mapping.product_name != clean_name and (db_mapping.status or "").lower() == "published":
            db_mapping.needs_republish = True
        db_mapping.product_name = clean_name
        updated_fields.append("product_name")

    if req.price is not None:
        from services.aftercool_service import parse_price
        price = parse_price(req.price)
        if price is None:
            raise HTTPException(status_code=400, detail="Некорректный формат цены. Укажите число больше 0 (например, 1299 или 1299.99)")
        db_mapping.price = str(int(price)) if price == price.to_integral_value() else f"{price:.2f}"
        db_mapping.has_manual_price = True
        updated_fields.append("price")

    db_mapping.last_synced_at = datetime.datetime.utcnow()
    db.commit()
    db.refresh(db_mapping)

    return {
        "status": "success",
        "product_ean": clean_ean,
        "account": acc,
        "product_name": db_mapping.product_name,
        "price": db_mapping.price,
        "updated_fields": updated_fields
    }


class ApplyPriceEndingRequest(BaseModel):
    account: Optional[str] = None
    ending: str = "99"
    product_eans: Optional[List[str]] = None
    items: Optional[List[Dict[str, Any]]] = None


@router.post("/factory/{factory_id}/apply-price-ending")
async def apply_price_ending(
    factory_id: str,
    req: ApplyPriceEndingRequest,
    current_user: models.User = Depends(auth.get_current_user),
    db: Session = Depends(get_db)
):
    """
    Applies custom cents ending (default .99) to prices of factory products:
    e.g. 1900 -> 1900.99, 1850.50 -> 1850.99.
    Marks has_manual_price = True to prevent Aftercool sync overwrite.
    Invalidates Redis products cache for the factory.
    """
    clean_fid = str(factory_id).strip()
    from services.factory_exclusions import lock_and_require_factory_eans_allowed, resolve_account_scope
    clean_eans = [str(e).strip() for e in (req.product_eans or []) if str(e).strip()]
    fallback_eans = [
        str(item.get("ean") or item.get("product_ean") or "").strip()
        for item in (req.items or [])
        if isinstance(item, dict) and (item.get("ean") or item.get("product_ean"))
    ]
    acc = resolve_account_scope(db, req.account, clean_fid, [*clean_eans, *fallback_eans])
    raw_ending = str(req.ending or "99").replace(".", "").replace(",", "").strip()
    if not raw_ending:
        clean_ending = "99"
    elif len(raw_ending) == 1:
        clean_ending = f"0{raw_ending}"
    else:
        clean_ending = raw_ending[:2]

    requested_eans = set(clean_eans) | set(fallback_eans)
    if requested_eans:
        lock_and_require_factory_eans_allowed(db, acc, clean_fid, requested_eans)

    query = db.query(models.ProductMapping).filter(
        models.ProductMapping.account_name == acc,
    )
    if req.product_eans is not None:
        if not clean_eans:
            return {
                "status": "success",
                "factory_id": clean_fid,
                "account": acc,
                "ending": clean_ending,
                "updated_count": 0,
                "updated_prices": {}
            }
        query = query.filter(models.ProductMapping.product_ean.in_(clean_eans))
    elif clean_fid:
        query = query.filter(models.ProductMapping.factory_id == clean_fid)
    else:
        raise HTTPException(status_code=400, detail="factory_id or product_eans is required")

    mappings = query.all()
    mappings_by_ean = {m.product_ean: m for m in mappings}

    # Fallback items map: look up any existing (account, ean) rows before creating new ones
    fallback_prices: Dict[str, Any] = {}
    missing_item_eans: List[str] = []
    if req.items:
        for it in req.items:
            e = str(it.get("ean") or it.get("product_ean") or "").strip()
            p = it.get("price") or it.get("price_af")
            if e and p:
                if clean_eans and e not in clean_eans:
                    continue
                fallback_prices[e] = p
                if e not in mappings_by_ean:
                    missing_item_eans.append(e)

    if missing_item_eans:
        existing_extra = db.query(models.ProductMapping).filter(
            models.ProductMapping.account_name == acc,
            models.ProductMapping.product_ean.in_(missing_item_eans),
        ).all()
        for em in existing_extra:
            if clean_fid and not em.factory_id:
                em.factory_id = clean_fid
            mappings_by_ean[em.product_ean] = em

    for e in missing_item_eans:
        if e not in mappings_by_ean:
            inherited_cat_id = None
            inherited_status = "Not Mapped"
            if acc == "XL":
                jv_m = db.query(models.ProductMapping).filter(
                    models.ProductMapping.product_ean == e,
                    models.ProductMapping.account_name == "JV"
                ).first()
                if jv_m and jv_m.category_id:
                    inherited_cat_id = jv_m.category_id
                    inherited_status = jv_m.status or "Need Attributes"

            new_m = models.ProductMapping(
                product_ean=e,
                account_name=acc,
                factory_id=clean_fid,
                category_id=inherited_cat_id,
                status=inherited_status if inherited_cat_id else "Not Mapped"
            )
            db.add(new_m)
            mappings_by_ean[e] = new_m

    updated_count = 0
    updated_prices: Dict[str, str] = {}
    now = datetime.datetime.utcnow()

    for ean, m in mappings_by_ean.items():
        if clean_eans and ean not in clean_eans:
            continue
        # Ensure uncategorized mapping status is Not Mapped
        if (not m.category_id or str(m.category_id).strip() in ("", "0", "None")) and (m.status or "").lower() in ("need attributes", "need_attributes", "partial", "ready"):
            m.status = "Not Mapped"
        raw_p = m.price if (m.price and str(m.price).strip() not in ("-", "—", "0", "0.0", "0.00")) else (m.price_af or fallback_prices.get(ean))
        if not raw_p or str(raw_p).strip() in ("-", "—", "None", "", "0", "0.0", "0.00"):
            continue

        try:
            cleaned_num_str = str(raw_p).replace("€", "").replace("EUR", "").replace("eur", "").replace(",", ".").strip()
            num_val = float(cleaned_num_str)
            if num_val <= 0:
                continue

            new_price = f"{int(num_val)}.{clean_ending}"
            m.price = new_price
            m.has_manual_price = True
            m.last_synced_at = now
            updated_prices[ean] = new_price
            updated_count += 1
        except Exception:
            continue

    if updated_count > 0:
        db.commit()

    # Clear Redis cache for this factory so next fetch reflects updated prices
    if clean_fid:
        try:
            from services.aftercool_service import invalidate_products_cache
            await invalidate_products_cache(acc, clean_fid)
        except Exception as e:
            pass

    return {
        "status": "success",
        "factory_id": clean_fid,
        "account": acc,
        "ending": clean_ending,
        "updated_count": updated_count,
        "updated_prices": updated_prices
    }

@router.post("/attributes")
async def save_attributes(mapping: AttributeMappingBase, db: Session = Depends(get_db)):
    from services.factory_exclusions import lock_and_require_factory_eans_allowed, resolve_account_scope
    acc = resolve_account_scope(db, mapping.account, mapping.factory_id, [mapping.product_ean])
    mapping.account = acc
    clean_ean = mapping.product_ean.strip()
    lock_and_require_factory_eans_allowed(db, acc, mapping.factory_id, [clean_ean])
    
    # Ensure product mapping exists for the requested account
    db_mapping = db.query(models.ProductMapping).filter(
        models.ProductMapping.product_ean == clean_ean,
        models.ProductMapping.account_name == acc
    ).first()
    if not db_mapping:
        db_mapping = models.ProductMapping(
            product_ean=clean_ean,
            account_name=acc,
            status="Need Attributes"
        )
        db.add(db_mapping)

    from services.okb_sync import clean_dimension_value, DIMENSION_ATTR_NAMES
    allowed_lookup = None
    if db_mapping and db_mapping.category_id:
        from services.categories_repo import get_allowed_attribute_names
        cat_allowed = get_allowed_attribute_names(db_mapping.category_id)
        if cat_allowed:
            allowed_lookup = {str(a).strip().lower(): str(a).strip() for a in cat_allowed}

    clean_attributes = {}
    for k, v in mapping.attributes.items():
        if not str(v).strip() or is_forbidden_warranty_attribute(k):
            continue
        k_clean = str(k).strip()
        v_clean = str(v).strip()

        # Whitelist filtering: if category schema is known, skip attributes that don't belong
        if allowed_lookup:
            canonical_k = allowed_lookup.get(k_clean.lower())
            if not canonical_k:
                continue
            k_clean = canonical_k

        if k_clean in DIMENSION_ATTR_NAMES or any(d in k_clean.lower() for d in ("breite", "höhe", "tiefe", "länge")):
            v_clean = clean_dimension_value(v_clean)
        clean_attributes[k_clean] = v_clean

    # 1. Brand Guard Self-Healing & Safety Check
    clean_attributes = sanitize_brand_attributes(acc, clean_attributes, ensure_marke=True)
    brand_errors = validate_brand_safety(acc, clean_attributes)
    if brand_errors:
        raise HTTPException(status_code=400, detail=" ; ".join(brand_errors))

    # 2. Clear old attributes for this specific account
    db.query(models.ProductAttribute).filter(
        models.ProductAttribute.product_ean == clean_ean,
        models.ProductAttribute.account_name == acc
    ).delete()
    
    # 3. Save new attributes with account_name
    for k, v in clean_attributes.items():
        if v and v.strip():
            db.add(models.ProductAttribute(
                product_ean=clean_ean,
                account_name=acc,
                attribute_name=k,
                attribute_value=v.strip()
            ))
        
    if not db_mapping:
        raise HTTPException(status_code=404, detail=f"Mapping for product {clean_ean} ({acc}) not found")
        
    # 4. Re-validate Product
    from services.validator import validate_product, get_missing_required_attributes
    errors = validate_product(clean_ean, db_mapping.category_id, clean_attributes)
    db_mapping.missing_attributes = get_missing_required_attributes(db_mapping.category_id, clean_attributes)
    
    if (db_mapping.status or "").lower() == "published":
        db_mapping.needs_republish = True
    elif errors:
        db_mapping.status = "Error"
    else:
        db_mapping.status = "Ready"
        db_mapping.last_error = None

    if mapping.ai_attributes is not None:
        db_mapping.ai_attributes = [
            a for a in mapping.ai_attributes
            if a in clean_attributes and str(clean_attributes[a]).strip()
        ]
        
    db.commit()
    return {"status": "success", "errors": errors, "account": acc}

@router.post("/attributes/bulk")
async def save_attributes_bulk(mapping: AttributeMappingBulk, db: Session = Depends(get_db)):
    from services.validator import validate_product

    clean_eans = [e.strip() for e in mapping.product_eans if e and e.strip()]
    from services.factory_exclusions import lock_and_require_factory_eans_allowed, resolve_account_scope
    acc = resolve_account_scope(db, mapping.account, mapping.factory_id, clean_eans)
    mapping.account = acc
    lock_and_require_factory_eans_allowed(db, acc, mapping.factory_id, clean_eans)

    clean_attributes = {k: v for k, v in mapping.attributes.items() if not is_forbidden_warranty_attribute(k)}

    # 1. Brand Guard Self-Healing & Safety Check
    clean_attributes = sanitize_brand_attributes(acc, clean_attributes, ensure_marke=False)
    brand_errors = validate_brand_safety(acc, clean_attributes)
    if brand_errors:
        raise HTTPException(status_code=400, detail=" ; ".join(brand_errors))

    if not clean_eans:
        return {"status": "success"}

    formatted_price: Optional[str] = None
    if mapping.price is not None and str(mapping.price).strip():
        from services.aftercool_service import parse_price
        parsed_price = parse_price(mapping.price)
        if parsed_price is None:
            raise HTTPException(
                status_code=400,
                detail="Некорректный формат цены. Укажите число больше 0 (например, 1299 или 1299.99)",
            )
        formatted_price = (
            str(int(parsed_price))
            if parsed_price == parsed_price.to_integral_value()
            else f"{parsed_price:.2f}"
        )

    keys = [k for k, v in clean_attributes.items() if v and v.strip()]
    if not keys and formatted_price is None:
        return {"status": "success"}

    mappings_for_bulk = db.query(models.ProductMapping).filter(
        models.ProductMapping.product_ean.in_(clean_eans),
        models.ProductMapping.account_name == acc
    ).all()
    mapping_by_ean = {m.product_ean: m for m in mappings_for_bulk}

    price_updated_count = 0
    if formatted_price is not None:
        now_utc = datetime.datetime.utcnow()
        for ean in clean_eans:
            m = mapping_by_ean.get(ean)
            if m is None:
                m = models.ProductMapping(
                    product_ean=ean,
                    account_name=acc,
                    factory_id=mapping.factory_id,
                    price=formatted_price,
                    has_manual_price=True,
                    status="Need Attributes",
                    last_synced_at=now_utc,
                )
                db.add(m)
                mapping_by_ean[ean] = m
                mappings_for_bulk.append(m)
            else:
                if mapping.factory_id and not m.factory_id:
                    m.factory_id = mapping.factory_id
                m.price = formatted_price
                m.has_manual_price = True
                m.last_synced_at = now_utc
            price_updated_count += 1

    if keys:
        # 2. Bulk delete old matching attributes strictly for this account
        db.query(models.ProductAttribute).filter(
            models.ProductAttribute.product_ean.in_(clean_eans),
            models.ProductAttribute.account_name == acc,
            models.ProductAttribute.attribute_name.in_(keys)
        ).delete(synchronize_session=False)

        # 3. Bulk add new attributes with account_name, respecting each product's category schema
        cat_by_ean = {m.product_ean: m.category_id for m in mappings_for_bulk}

        from services.categories_repo import get_allowed_attribute_names
        allowed_by_cat = {}

        new_attrs = []
        for ean in clean_eans:
            prod_cat = cat_by_ean.get(ean)
            if not prod_cat:
                continue
            if prod_cat not in allowed_by_cat:
                cat_allowed = get_allowed_attribute_names(prod_cat)
                allowed_by_cat[prod_cat] = {str(a).strip().lower(): str(a).strip() for a in cat_allowed} if cat_allowed else None
            prod_allowed = allowed_by_cat[prod_cat]

            for k in keys:
                k_clean = k
                if prod_allowed:
                    canonical_k = prod_allowed.get(k.lower().strip())
                    if not canonical_k:
                        # Not allowed in this product's category schema -> skip
                        continue
                    k_clean = canonical_k
                new_attrs.append(
                    models.ProductAttribute(
                        product_ean=ean,
                        account_name=acc,
                        attribute_name=k_clean,
                        attribute_value=clean_attributes[k].strip()
                    )
                )
        if new_attrs:
            db.add_all(new_attrs)
        db.flush()

        # 4. Bulk re-validate all affected mappings for this account
        mappings_to_validate = [m for m in mappings_for_bulk if m.category_id]
        all_db_attrs = db.query(models.ProductAttribute).filter(
            models.ProductAttribute.product_ean.in_(clean_eans),
            models.ProductAttribute.account_name == acc
        ).all()

        attrs_by_ean = {}
        for a in all_db_attrs:
            if a.product_ean not in attrs_by_ean:
                attrs_by_ean[a.product_ean] = {}
            attrs_by_ean[a.product_ean][a.attribute_name] = a.attribute_value

        keys_to_remove = set(clean_attributes.keys()) - set(mapping.ai_attributes or [])
        for m in mappings_to_validate:
            existing_ai = set(m.ai_attributes or [])
            if mapping.ai_attributes:
                existing_ai.update(mapping.ai_attributes)
            if keys_to_remove:
                existing_ai.difference_update(keys_to_remove)
            m.ai_attributes = list(existing_ai)

            attr_dict = attrs_by_ean.get(m.product_ean, {})
            errors = validate_product(m.product_ean, m.category_id, attr_dict)
            from services.validator import get_missing_required_attributes
            m.missing_attributes = get_missing_required_attributes(m.category_id, attr_dict)
            if (m.status or "").lower() == "published":
                m.needs_republish = True
            elif errors:
                m.status = "Error"
            else:
                m.status = "Ready"
                m.last_error = None

    db.commit()
    return {
        "status": "success",
        "updated_price": formatted_price,
        "price_updated_count": price_updated_count,
    }

@router.get("/attribute-presets")
async def get_attribute_presets(account: str = "JV"):
    """
    Returns default attribute presets according to the account (JV/XL),
    including universal constants, target group options, and sofa presets.
    """
    return get_presets_payload(account)

@router.post("/apply-defaults")
async def apply_defaults_bulk(req: ApplyDefaultsRequest, db: Session = Depends(get_db)):
    """
    Applies standard default constants (green), account branding (blue JV/XL),
    and optional target group/design options to selected products in bulk,
    strictly scoped to req.account, then re-validates mapping status.
    """
    from services.validator import validate_product

    if not req.product_eans:
        return {"status": "success", "total": 0, "updated": 0, "ready": 0, "errors": 0}

    from services.factory_exclusions import lock_and_require_factory_eans_allowed, resolve_account_scope
    req.account = resolve_account_scope(db, req.account, req.factory_id, req.product_eans)
    lock_and_require_factory_eans_allowed(db, req.account, req.factory_id, req.product_eans)

    defaults_to_apply = get_attributes_for_apply(
        account=req.account,
        target_group=req.target_group,
        design=req.design
    )

    if not defaults_to_apply:
        return {"status": "success", "total": len(req.product_eans), "updated": 0, "ready": 0, "errors": 0}

    # Fetch existing mappings to know the category for each EAN and avoid schema mismatch
    mappings = db.query(models.ProductMapping).filter(
        models.ProductMapping.product_ean.in_(req.product_eans),
        models.ProductMapping.account_name == req.account
    ).all()
    mapping_by_ean = {m.product_ean: m for m in mappings}

    # Fetch existing attributes for all requested eans and this account
    existing_attrs = db.query(models.ProductAttribute).filter(
        models.ProductAttribute.product_ean.in_(req.product_eans),
        models.ProductAttribute.account_name == req.account
    ).all()

    # Organize existing attributes by EAN and lowercased attribute name
    attrs_by_ean: Dict[str, Dict[str, models.ProductAttribute]] = {}
    for a in existing_attrs:
        attrs_by_ean.setdefault(a.product_ean, {})[a.attribute_name.strip().lower()] = a

    new_attrs = []
    updated_count = 0
    for ean in req.product_eans:
        ean_map = attrs_by_ean.setdefault(ean, {})
        cat_id = mapping_by_ean.get(ean).category_id if mapping_by_ean.get(ean) else None
        allowed = get_allowed_attribute_names(cat_id) if cat_id else None

        for k, v in defaults_to_apply.items():
            if is_forbidden_warranty_attribute(k):
                continue
            # Whitelisting: only apply default if allowed in this category schema
            if allowed is not None and k not in allowed:
                continue

            k_lower = k.strip().lower()
            if k_lower in ean_map:
                existing_obj = ean_map[k_lower]
                if req.overwrite_existing or not str(existing_obj.attribute_value or "").strip():
                    if existing_obj.attribute_value != str(v):
                        existing_obj.attribute_value = str(v)
                        updated_count += 1
            else:
                new_obj = models.ProductAttribute(
                    product_ean=ean,
                    account_name=req.account,
                    attribute_name=k,
                    attribute_value=str(v)
                )
                new_attrs.append(new_obj)
                ean_map[k_lower] = new_obj
                updated_count += 1

    if new_attrs:
        db.add_all(new_attrs)
    db.flush()

    ready_count = 0
    error_count = 0

    applied_keys = set(defaults_to_apply.keys())
    for m in mappings:
        if m.ai_attributes:
            m.ai_attributes = [a for a in m.ai_attributes if a not in applied_keys]

        if not m.category_id:
            continue
        # Status protection: never downgrade a Published product to Ready or Error
        if (m.status or "").lower() == "published":
            m.needs_republish = True
            ready_count += 1
            continue

        prod_attrs = {
            a_obj.attribute_name: a_obj.attribute_value
            for a_obj in attrs_by_ean.get(m.product_ean, {}).values()
        }
        errors = validate_product(m.product_ean, m.category_id, prod_attrs)
        if errors:
            m.status = "Error"
            error_count += 1
        else:
            m.status = "Ready"
            ready_count += 1

    db.commit()

    return {
        "status": "success",
        "total": len(req.product_eans),
        "updated": updated_count,
        "ready": ready_count,
        "errors": error_count,
        "applied_attributes_count": len(defaults_to_apply)
    }

@router.post("/transfer-to-account")
async def transfer_to_account(req: TransferAccountRequest, db: Session = Depends(get_db)):
    """
    Transfers category mapping and attributes from source_account (e.g. JV) to target_account (e.g. XL).
    All product characteristics (dimensions, colors, materials, design, etc.) are kept.
    All company-identifying brand attributes (Marke, WEEE, Materialhinweis, BattVO, etc.)
    are cleanly replaced with the target account's canonical credentials.
    """
    from services.brand_guard import prepare_attributes_for_transfer, sanitize_brand_text
    from services.validator import validate_product
    from services.categories_repo import get_allowed_attribute_names
    from services.aftercool_twin import resolve_twin_product

    src_acc_str = req.source_account.value if hasattr(req.source_account, "value") else str(req.source_account)
    tgt_acc_str = req.target_account.value if hasattr(req.target_account, "value") else str(req.target_account)

    if src_acc_str == tgt_acc_str:
        raise HTTPException(status_code=400, detail="Source and target accounts must be different.")

    if req.factory_id:
        from services.factory_exclusions import require_factory_eans_allowed
        source_eans = req.product_eans or db.query(models.ProductMapping.product_ean).filter(
            models.ProductMapping.account_name == req.source_account,
            models.ProductMapping.factory_id == req.factory_id,
        ).all()
        if not req.product_eans:
            source_eans = [row[0] for row in source_eans]
        require_factory_eans_allowed(db, src_acc_str, req.factory_id, source_eans)

    # 1. Query source mappings
    query = db.query(models.ProductMapping).filter(
        models.ProductMapping.account_name == req.source_account
    )
    if req.factory_id:
        query = query.filter(models.ProductMapping.factory_id == req.factory_id)
    if req.product_eans:
        query = query.filter(models.ProductMapping.product_ean.in_(req.product_eans))
    if req.only_ready:
        query = query.filter(models.ProductMapping.status == "Ready")

    source_mappings = query.all()
    from services.factory_exclusions import require_factory_eans_allowed
    # An explicit cross-account selection without its source factory cannot be
    # used to infer which protected factory the user selected.
    require_factory_eans_allowed(
        db, src_acc_str, req.factory_id,
        [m.product_ean for m in source_mappings] if source_mappings else (req.product_eans or []),
    )
    resolved_target_factory_id = req.target_factory_id
    source_fid = req.factory_id or (source_mappings[0].factory_id if source_mappings else None)
    if not resolved_target_factory_id and source_fid:
        from services.aftercool_twin import resolve_target_factory_id
        resolved_target_factory_id = await resolve_target_factory_id(source_fid, src_acc_str, tgt_acc_str)

    if not source_mappings:
        return {
            "status": "success",
            "transferred_count": 0,
            "ready_count": 0,
            "error_count": 0,
            "message": "No matching source mappings found.",
            "target_factory_id": resolved_target_factory_id
        }

    if not resolved_target_factory_id:
        raise HTTPException(
            status_code=409,
            detail=f"Target factory could not be resolved in {tgt_acc_str} for source factory {source_fid}. Manual mapping required."
        )

    from services.factory_exclusions import lock_and_require_factory_eans_allowed
    lock_and_require_factory_eans_allowed(
        db, tgt_acc_str, resolved_target_factory_id, [m.product_ean for m in source_mappings]
    )

    src_eans = [m.product_ean for m in source_mappings]

    # 2. Fetch all attributes from source account in one query
    src_attrs_all = db.query(models.ProductAttribute).filter(
        models.ProductAttribute.product_ean.in_(src_eans),
        models.ProductAttribute.account_name == req.source_account
    ).all()
    attrs_by_ean = defaultdict(dict)
    for a in src_attrs_all:
        attrs_by_ean[a.product_ean][a.attribute_name] = a.attribute_value

    # 3. Resolve target & source factory product indexes once (preserves duplicate-title items)
    from services.aftercool_twin import (
        get_factory_product_index,
        match_twin_candidate,
        _normalize_title,
    )
    target_by_name = {}
    if resolved_target_factory_id:
        try:
            target_by_name, _ = await get_factory_product_index(resolved_target_factory_id, tgt_acc_str)
        except Exception as e:
            logger.warning(f"Could not load target factory product index: {e}")

    # Always fetch original Aftercool metadata for the source factory so twin matching
    # succeeds even when product_name was edited (manually or via AI) in source_account,
    # and disambiguates duplicate titles by price + image_url.
    src_by_ean = {}
    if source_fid:
        try:
            _, src_by_ean = await get_factory_product_index(source_fid, src_acc_str)
        except Exception as e:
            logger.warning(f"Could not load source factory product index: {e}")

    target_info_by_src_ean = {}
    all_target_eans = set()
    unresolved_twins = []
    for src_m in source_mappings:
        src_ean = src_m.product_ean
        src_info = src_by_ean.get(src_ean) or {}
        orig_aftercool_name = src_info.get("name")
        src_match_price = src_info.get("price") or src_m.price_af or src_m.price
        src_match_img = src_info.get("image_key") or src_m.image_url
        tgt_fid = resolved_target_factory_id
        tgt_ean = None

        if target_by_name:
            # 1) Primary match: original Aftercool source title -> Aftercool target candidates
            candidates = (
                target_by_name.get(_normalize_title(orig_aftercool_name))
                if orig_aftercool_name
                else None
            )
            # 2) Fallback: local DB product_name (e.g. if product was not in Aftercool index)
            if not candidates and src_m.product_name:
                candidates = target_by_name.get(_normalize_title(src_m.product_name))
            if candidates:
                tgt_ean = match_twin_candidate(
                    candidates,
                    src_price=src_match_price,
                    src_image_key=src_match_img,
                    used_target_eans=all_target_eans,
                )

        raw_target_title = src_m.product_name or orig_aftercool_name
        tgt_pname = sanitize_brand_text(tgt_acc_str, raw_target_title) if raw_target_title else None

        if not tgt_ean:
            unresolved_twins.append(src_ean)
        else:
            all_target_eans.add(tgt_ean)
        target_info_by_src_ean[src_ean] = (tgt_fid, tgt_ean, tgt_pname)

    if req.product_eans and len(req.product_eans) == 1 and unresolved_twins:
        raise HTTPException(
            status_code=409,
            detail=f"Twin product not found in {tgt_acc_str} for EAN {unresolved_twins[0]}. Manual mapping required."
        )

    # 4. Bulk clean old attributes in target account in ONE query (not N queries)
    if req.copy_attributes and all_target_eans:
        db.query(models.ProductAttribute).filter(
            models.ProductAttribute.product_ean.in_(list(all_target_eans)),
            models.ProductAttribute.account_name == req.target_account
        ).delete(synchronize_session=False)

    # 5. Bulk fetch all existing target mappings in ONE query (not N queries)
    existing_tgt_mappings = {}
    if all_target_eans:
        existing_rows = db.query(models.ProductMapping).filter(
            models.ProductMapping.product_ean.in_(list(all_target_eans)),
            models.ProductMapping.account_name == req.target_account
        ).all()
        for r in existing_rows:
            existing_tgt_mappings[r.product_ean] = r

    target_attrs_dict = {}
    transferred_count = 0
    ready_count = 0
    error_count = 0

    def _is_pos_price(v):
        if not v:
            return False
        clean = str(v).replace("€", "").replace("EUR", "").replace("eur", "").replace(" ", "").replace(",", ".").strip()
        try:
            return float(clean) > 0.0001
        except (ValueError, TypeError):
            return False

    for src_m in source_mappings:
        src_ean = src_m.product_ean
        src_attr_dict = attrs_by_ean.get(src_ean, {})
        tgt_fid, tgt_ean, tgt_pname = target_info_by_src_ean[src_ean]
        if not tgt_ean:
            continue

        transformed = prepare_attributes_for_transfer(
            source_account=src_acc_str,
            target_account=tgt_acc_str,
            source_attributes=src_attr_dict
        )

        final_tgt_fid = req.target_factory_id or tgt_fid
        if not final_tgt_fid:
            continue
        target_cat_id = src_m.category_id if req.copy_categories else None

        # Schema whitelisting for target category
        if target_cat_id:
            allowed = get_allowed_attribute_names(target_cat_id)
            if allowed is not None:
                transformed = {k: v for k, v in transformed.items() if k in allowed}

        if req.copy_attributes:
            for k, v in transformed.items():
                if v and str(v).strip():
                    target_attrs_dict[(tgt_ean, k)] = {
                        "product_ean": tgt_ean,
                        "account_name": req.target_account,
                        "attribute_name": k,
                        "attribute_value": str(v).strip()
                    }

        tgt_m = existing_tgt_mappings.get(tgt_ean)

        final_src_price = src_m.price if _is_pos_price(src_m.price) else (src_m.price_af if _is_pos_price(src_m.price_af) else None)
        final_src_price_af = src_m.price_af if _is_pos_price(src_m.price_af) else None

        is_native_target = (
            (tgt_acc_str == "XL" and str(final_tgt_fid).startswith("48")) or
            (tgt_acc_str == "JV" and str(final_tgt_fid).startswith("50"))
        )
        mapping_source_acc = None if is_native_target else src_acc_str

        if not tgt_m:
            tgt_m = models.ProductMapping(
                product_ean=tgt_ean,
                factory_id=final_tgt_fid,
                account_name=req.target_account,
                source_account=mapping_source_acc,
                category_id=target_cat_id,
                product_name=tgt_pname or sanitize_brand_text(tgt_acc_str, src_m.product_name),
                has_ai_title=bool(src_m.has_ai_title),
                price=final_src_price,
                has_manual_price=bool(getattr(src_m, "has_manual_price", False)) if _is_pos_price(src_m.price) else False,
                price_af=final_src_price_af,
                image_url=src_m.image_url,
                last_synced_at=src_m.last_synced_at
            )
            db.add(tgt_m)
            existing_tgt_mappings[tgt_ean] = tgt_m
        else:
            if req.copy_categories:
                tgt_m.category_id = target_cat_id
            tgt_m.factory_id = final_tgt_fid
            tgt_m.source_account = mapping_source_acc
            resolved_title = tgt_pname or sanitize_brand_text(tgt_acc_str, src_m.product_name)
            if resolved_title:
                tgt_m.product_name = resolved_title
                tgt_m.has_ai_title = bool(src_m.has_ai_title)
            if _is_pos_price(src_m.price):
                tgt_m.price = src_m.price
                tgt_m.has_manual_price = bool(getattr(src_m, "has_manual_price", False))
            elif _is_pos_price(src_m.price_af) and not _is_pos_price(tgt_m.price):
                tgt_m.price = src_m.price_af
            if _is_pos_price(src_m.price_af):
                tgt_m.price_af = src_m.price_af
            if src_m.image_url:
                tgt_m.image_url = src_m.image_url

        if req.copy_attributes:
            tgt_m.ai_attributes = [a for a in (src_m.ai_attributes or []) if a in transformed]

        # Validate in target account
        errors = validate_product(tgt_ean, tgt_m.category_id, transformed)
        if errors:
            tgt_m.status = "Error"
            error_count += 1
        else:
            tgt_m.status = "Ready"
            ready_count += 1

        transferred_count += 1

    new_target_attrs = list(target_attrs_dict.values())
    if new_target_attrs:
        db.bulk_insert_mappings(models.ProductAttribute, new_target_attrs)

    db.commit()

    return {
        "status": "success",
        "transferred_count": transferred_count,
        "transferred_mappings": transferred_count,
        "transferred_attributes": len(new_target_attrs),
        "ready_count": ready_count,
        "error_count": error_count,
        "unresolved_twins_count": len(unresolved_twins),
        "unresolved_twins": unresolved_twins,
        "source_account": src_acc_str,
        "target_account": tgt_acc_str,
        "target_factory_id": resolved_target_factory_id
    }

class MassEditSchemaRequest(BaseModel):
    product_eans: List[str]
    account: Optional[str] = None
    factory_id: Optional[str] = None

@router.post("/mass-edit/schema")
async def get_mass_edit_schema(req: MassEditSchemaRequest, db: Session = Depends(get_db)):
    """
    Returns the intersection of attribute schemas across all categories of selected products,
    along with each product's current attribute values for those shared attributes,
    strictly scoped to req.account.
    """
    if not req.product_eans:
        return {"shared_attrs": [], "other_attrs": [], "current_values": {}, "categories": []}

    from services.factory_exclusions import resolve_account_scope, require_factory_eans_allowed
    req.account = resolve_account_scope(db, req.account, req.factory_id, req.product_eans)
    require_factory_eans_allowed(db, req.account, req.factory_id, req.product_eans)

    mappings_list = db.query(models.ProductMapping).filter(
        models.ProductMapping.product_ean.in_(req.product_eans),
        models.ProductMapping.account_name == req.account
    ).all()

    if not mappings_list:
        return {"shared_attrs": [], "other_attrs": [], "current_values": {}, "current_prices": {}, "categories": [], "unmapped_eans": req.product_eans, "total_eans": len(req.product_eans), "mapped_eans": 0}

    current_prices: dict = {}
    for m in mappings_list:
        eff_price = m.price if (m.price is not None and str(m.price).strip()) else (
            m.price_af if (m.price_af is not None and str(m.price_af).strip() and not m.has_manual_price) else None
        )
        if eff_price is not None:
            current_prices[m.product_ean] = str(eff_price).strip()

    cat_to_eans: dict = {}
    ean_to_cat: dict = {}
    for m in mappings_list:
        if not m.category_id:
            continue
        cid = str(m.category_id)
        cat_to_eans.setdefault(cid, []).append(m.product_ean)
        ean_to_cat[m.product_ean] = cid

    if not cat_to_eans:
        return {"shared_attrs": [], "other_attrs": [], "current_values": {}, "current_prices": current_prices, "categories": [], "unmapped_eans": req.product_eans, "total_eans": len(req.product_eans), "mapped_eans": 0}

    from services.categories_repo import get_category_by_id, get_groups

    def load_schema_for_cat(cat_id: str) -> list:
        cat = get_category_by_id(cat_id)
        if not cat:
            return []
        group_id = str(cat.get("category_group_id", ""))
        group_data = get_groups().get(group_id)
        if not group_data:
            return []
        raw_attrs = group_data.get("attributes", {}).get("attributes", [])
        result = []
        for a in raw_attrs:
            if is_forbidden_warranty_attribute(a.get("name")):
                continue
            is_req = a.get("relevance") == "HIGH" or a.get("name") == "Marke"
            if a.get("name") == "Ausführung":
                is_req = False
            options = [
                v if isinstance(v, str) else v.get("value", str(v))
                for v in a.get("allowedValues", [])
            ] if a.get("allowedValues") else None
            if a.get("name") in {"Holzart", "Holzart Bettgestell"} and not options:
                options = ["Buche", "Kiefer"]

            attr_type = "text"
            if a.get("type") in ("FLOAT", "INTEGER"):
                attr_type = "number"
            elif options:
                attr_type = "select"
            result.append({
                "id": str(a.get("attributeId", "")),
                "name": a.get("name", ""),
                "type": attr_type,
                "required": is_req,
                "options": options
            })
        return result

    schemas_by_cat: dict = {}
    for cid in cat_to_eans.keys():
        schemas_by_cat[cid] = load_schema_for_cat(cid)

    all_cat_ids = list(cat_to_eans.keys())

    if len(all_cat_ids) == 1:
        shared_names = {a["name"] for a in schemas_by_cat[all_cat_ids[0]]}
    else:
        sets = [set(a["name"] for a in schemas_by_cat[cid]) for cid in all_cat_ids]
        shared_names = sets[0].intersection(*sets[1:])

    first_schema = schemas_by_cat[all_cat_ids[0]]
    required_in_any = set()
    for schema in schemas_by_cat.values():
        for a in schema:
            if a["required"]:
                required_in_any.add(a["name"])

    shared_attrs = []
    for a in first_schema:
        if a["name"] in shared_names:
            shared_attrs.append({
                **a,
                "required": a["name"] in required_in_any,
                "from_multiple_cats": len(all_cat_ids) > 1
            })

    other_attrs_dict = {}
    for cid, schema in schemas_by_cat.items():
        cat_info = get_category_by_id(cid)
        cat_name = cat_info.get("name", cid) if cat_info else cid
        ean_count = len(cat_to_eans.get(cid, []))
        for a in schema:
            name = a["name"]
            if name in shared_names:
                continue
            if name not in other_attrs_dict:
                other_attrs_dict[name] = {
                    **a,
                    "applicable_categories": [cat_name],
                    "applicable_eans_count": ean_count,
                    "from_multiple_cats": False
                }
            else:
                existing = other_attrs_dict[name]
                if cat_name not in existing["applicable_categories"]:
                    existing["applicable_categories"].append(cat_name)
                    existing["applicable_eans_count"] += ean_count
                    existing["from_multiple_cats"] = True
                if a["required"]:
                    existing["required"] = True
                if a.get("options"):
                    if not existing.get("options"):
                        existing["options"] = list(a["options"])
                    else:
                        for opt in a["options"]:
                            if opt not in existing["options"]:
                                existing["options"].append(opt)

    other_attrs = list(other_attrs_dict.values())
    other_attrs.sort(key=lambda x: (not x["required"], -x["applicable_eans_count"], x["name"]))

    db_attrs = db.query(models.ProductAttribute).filter(
        models.ProductAttribute.product_ean.in_(req.product_eans),
        models.ProductAttribute.account_name == req.account
    ).all()

    current_values: dict = {}
    for a in db_attrs:
        current_values.setdefault(a.product_ean, {})[a.attribute_name] = a.attribute_value

    cat_infos = []
    for cid, eans in cat_to_eans.items():
        cat = get_category_by_id(cid)
        cat_name = cat.get("name", cid) if cat else cid
        cat_infos.append({"id": cid, "name": cat_name, "ean_count": len(eans)})

    unmapped_eans = [e for e in req.product_eans if e not in ean_to_cat]

    return {
        "shared_attrs": shared_attrs,
        "other_attrs": other_attrs,
        "current_values": current_values,
        "current_prices": current_prices,
        "categories": cat_infos,
        "unmapped_eans": unmapped_eans,
        "total_eans": len(req.product_eans),
        "mapped_eans": len([e for e in req.product_eans if e in ean_to_cat])
    }


class GenerateAiTitlesRequest(BaseModel):
    factory_id: str
    account: str
    eans: Optional[List[str]] = None
    titles: Optional[Dict[str, str]] = None
    current_title: Optional[str] = None
    mode: Optional[str] = None  # "over_70_only" or "all"
    force: Optional[bool] = False  # If True, bypass protection and regenerate even if already has AI title
    category_id: Optional[str] = None
    category_name: Optional[str] = None


def _truncate_title_safely(title: str, max_len: int = 70) -> str:
    import re
    title = (title or "").strip().strip('"').strip("'").strip("`").strip()
    title = re.sub(r"\s+", " ", title)
    if len(title) <= max_len:
        return title
    truncated = title[:max_len]
    last_space = truncated.rfind(" ")
    if last_space > 0:
        truncated = truncated[:last_space]
    return truncated.rstrip(" ,;:-.")


@router.post("/generate-ai-titles")
async def generate_ai_titles(
    req: GenerateAiTitlesRequest,
    current_user: models.User = Depends(auth.get_current_user),
    db: Session = Depends(get_db)
):
    target_account = str(req.account or "").strip().upper()
    if target_account not in ("JV", "XL"):
        raise HTTPException(status_code=400, detail="Account must be JV or XL")

    factory_id_clean = str(req.factory_id or "").strip()
    if not factory_id_clean:
        raise HTTPException(status_code=400, detail="factory_id is required")

    clean_eans = [e.strip() for e in (req.eans or []) if e and e.strip()]
    from services.factory_exclusions import require_factory_eans_allowed, lock_and_require_factory_eans_allowed
    if clean_eans:
        require_factory_eans_allowed(db, target_account, factory_id_clean, clean_eans)

    # 1. Resolve OpenAI API key
    custom_api_key = resolve_openai_key(db=db, user=current_user)
    if not custom_api_key:
        raise HTTPException(
            status_code=400,
            detail="OPENAI_API_KEY_MISSING",
            headers={"x-error-code": "OPENAI_API_KEY_MISSING"}
        )

    from services.categories_service import resolve_category_names

    # 2. Query target products with strict account isolation.
    # When explicit EANs are provided, look them up by (account_name, product_ean)
    # regardless of factory_id so existing mappings with a legacy/empty factory_id
    # are never missed or overwritten with an empty "Not Mapped" row.
    query = db.query(models.ProductMapping).filter(
        models.ProductMapping.account_name == target_account
    )
    if clean_eans:
        query = query.filter(models.ProductMapping.product_ean.in_(clean_eans))
    else:
        query = query.filter(models.ProductMapping.factory_id == factory_id_clean)

    mappings = query.all()
    if clean_eans and factory_id_clean:
        for m in mappings:
            if not m.factory_id:
                m.factory_id = factory_id_clean

    # Clean incoming titles from client
    clean_titles = {str(k).strip(): str(v).strip() for k, v in (req.titles or {}).items() if v and str(v).strip()}
    single_title = str(req.current_title or "").strip()

    # Strict Protection & Resilience:
    # If specific EANs were selected/requested (e.g. from drawer or selection)
    # but some don't have a ProductMapping row in this account yet:
    # Create them while strictly inheriting category/status from JV (if target is XL)
    # or using req.category_id, ensuring categories and attributes are never lost.
    if clean_eans:
        existing_eans = {m.product_ean for m in mappings}
        for ean in clean_eans:
            if ean not in existing_eans:
                jv_m = db.query(models.ProductMapping).filter(
                    models.ProductMapping.product_ean == ean,
                    models.ProductMapping.account_name == "JV"
                ).first()
                cat_id = req.category_id or (jv_m.category_id if jv_m else None)
                st = jv_m.status if (jv_m and jv_m.status) else ("Need Attributes" if cat_id else "Not Mapped")
                initial_title = clean_titles.get(ean) or (single_title if len(clean_eans) == 1 else None) or (jv_m.product_name if jv_m else None)
                new_pm = models.ProductMapping(
                    product_ean=ean,
                    factory_id=factory_id_clean,
                    account_name=target_account,
                    category_id=cat_id,
                    status=st,
                    product_name=initial_title,
                    price=(jv_m.price if jv_m else None)
                )
                db.add(new_pm)
                mappings.append(new_pm)
        db.flush()

    # Snapshot original categories and statuses for strict preservation guard
    original_categories = {m.product_ean: m.category_id for m in mappings if m.category_id}
    original_statuses = {m.product_ean: m.status for m in mappings if m.status}

    # 3. Apply filtering and token protection:
    skipped_count = 0
    if clean_eans:
        # If user explicitly selected products, process all of them without dropping <= 70 chars
        if req.mode == "over_70_only":
            mappings = [m for m in mappings if len(clean_titles.get(m.product_ean) or m.product_name or "") > 70]
    else:
        # Mass whole-factory generation:
        if req.mode == "over_70_only":
            mappings = [m for m in mappings if len(clean_titles.get(m.product_ean) or m.product_name or "") > 70]
        elif not req.force:
            total_before = len(mappings)
            # Protect products that already have an AI title from repeated generation
            mappings = [m for m in mappings if not (m.has_ai_title is True)]
            skipped_count = total_before - len(mappings)

    if not mappings:
        msg = (
            f"Защита от повторной траты токенов: все {skipped_count} товаров уже имеют сгенерированное ИИ-название и были пропущены."
            if skipped_count > 0
            else "Нет товаров, требующих обновления названия"
        )
        return {
            "status": "success",
            "total": 0,
            "skipped_count": skipped_count,
            "updated": {},
            "errors": {},
            "message": msg
        }

    # 4. Resolve categories batch in 1 query
    cat_ids = {m.category_id for m in mappings if m.category_id}
    if req.category_id:
        cat_ids.add(req.category_id)
    cat_names = resolve_category_names(cat_ids, db)
    if req.category_id and req.category_name:
        cat_names[str(req.category_id)] = req.category_name

    # 5. Concurrently generate titles with Semaphore(15) using saved bullet points & attributes
    from services.ai_model_config import resolve_ai_model_preset
    active_model_preset = resolve_ai_model_preset(db=db, user=current_user, account=target_account)
    title_context_map = load_title_context_map(db, target_account, [m.product_ean for m in mappings])
    sem = asyncio.Semaphore(15)
    updated_map: Dict[str, str] = {}
    errors_map: Dict[str, str] = {}

    async def generate_one(pm: models.ProductMapping):
        ean = pm.product_ean
        current_title = (
            clean_titles.get(ean)
            or (single_title if len(clean_eans) == 1 else "")
            or (pm.product_name or "")
        ).strip()

        # Guard: never send empty, placeholder, or invalid titles to AI
        if not is_valid_source_title(current_title):
            errors_map[ean] = "Отсутствует или недействительно исходное название товара"
            return

        cat_name = cat_names.get(str(pm.category_id), "") or req.category_name or "Möbel"
        ctx_data = title_context_map.get(ean, {})

        async with sem:
            new_title = await generate_single_ai_title(
                api_key=custom_api_key,
                current_title=current_title,
                category_name=cat_name,
                bullet_points=ctx_data.get("bullet_points"),
                attributes=ctx_data.get("attributes"),
                model_preset=active_model_preset,
            )
            if new_title:
                updated_map[ean] = new_title
            else:
                errors_map[ean] = "Не удалось сгенерировать корректное название товара"

    await asyncio.gather(*(generate_one(m) for m in mappings))

    # 6. Persist updates to DB in a single commit with strict category & attribute protection
    if updated_map:
        lock_and_require_factory_eans_allowed(db, target_account, factory_id_clean, [m.product_ean for m in mappings])
        now_utc = datetime.datetime.utcnow()
        for pm in mappings:
            if pm.product_ean in updated_map:
                pm.product_name = updated_map[pm.product_ean]
                pm.has_ai_title = True
                pm.last_synced_at = now_utc

                # Strict safety guard: Category must NEVER be wiped, cleared, or reset by AI title generation
                orig_cat = original_categories.get(pm.product_ean)
                if orig_cat and not pm.category_id:
                    pm.category_id = orig_cat
                elif not pm.category_id and req.category_id:
                    pm.category_id = req.category_id

                # Status preservation guard: Never reset 'Ready' or mapped product to 'Not Mapped'
                orig_st = original_statuses.get(pm.product_ean)
                if orig_st and orig_st.lower() == "published":
                    pm.status = orig_st
                    pm.needs_republish = True
                elif orig_st and orig_st in ("Ready", "Need Attributes", "Error"):
                    pm.status = orig_st
                elif pm.category_id and pm.status == "Not Mapped":
                    pm.status = "Need Attributes"

        db.commit()

    return {
        "status": "success",
        "total": len(mappings),
        "skipped_count": skipped_count,
        "updated": updated_map,
        "errors": errors_map
    }


class OttoPricePushRequest(BaseModel):
    factory_id: str
    account: str
    product_eans: Optional[List[str]] = None


@router.post("/otto-prices/preview")
def preview_otto_prices(req: OttoPricePushRequest, db: Session = Depends(get_db)):
    """Preview all factory products with unsynced manual prices ready for POST /v5/products/prices."""
    from services.factory_exclusions import resolve_account_scope, require_factory_eans_allowed
    from services.otto_price_push_service import preview_factory_price_updates

    acc = resolve_account_scope(db, req.account, req.factory_id, req.product_eans or [])
    if req.product_eans:
        require_factory_eans_allowed(db, acc, req.factory_id, req.product_eans)
    try:
        return preview_factory_price_updates(
            db,
            account=acc,
            factory_id=req.factory_id,
            product_eans=req.product_eans,
        )
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err)) from None


@router.post("/otto-prices/push")
async def push_otto_prices(req: OttoPricePushRequest, db: Session = Depends(get_db)):
    """Push unsynced manual prices directly to OTTO Market via POST /v5/products/prices."""
    from starlette.concurrency import run_in_threadpool
    from services.factory_exclusions import resolve_account_scope, require_factory_eans_allowed
    from services.otto_price_push_service import push_factory_price_updates

    acc = resolve_account_scope(db, req.account, req.factory_id, req.product_eans or [])
    if req.product_eans:
        require_factory_eans_allowed(db, acc, req.factory_id, req.product_eans)
    try:
        return await run_in_threadpool(
            push_factory_price_updates,
            db,
            account=acc,
            factory_id=req.factory_id,
            product_eans=req.product_eans,
        )
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err)) from None


class OttoDeactivateRequest(BaseModel):
    account: str
    eans: List[str] = []


@router.post("/otto-deactivate/preview")
def otto_deactivate_preview(
    req: OttoDeactivateRequest,
    current_user: models.User = Depends(auth.get_current_user),
    db: Session = Depends(get_db),
):
    """Read-only preview of OTTO deactivation, mapping reset, and Drip Feed removal."""
    from services.otto_deactivate_service import preview_deactivation

    try:
        return preview_deactivation(db=db, account=req.account, raw_eans=req.eans)
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err)) from None


@router.post("/otto-deactivate/execute")
async def otto_deactivate_execute(
    req: OttoDeactivateRequest,
    current_user: models.User = Depends(auth.get_current_user),
    db: Session = Depends(get_db),
):
    """Deactivate SKUs on OTTO (POST /v5/products/active-status), remove PENDING Drip Feed items, and reset local mappings."""
    from starlette.concurrency import run_in_threadpool
    from services.otto_deactivate_service import execute_deactivation

    try:
        return await run_in_threadpool(
            execute_deactivation,
            db,
            req.account,
            req.eans,
        )
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err)) from None



