"""
This module contains the monsters routes for the FastAPI app.

Monster logic (catalog resolution, display-name healing, art files) lives in
``app/services/monster_service.py``; these endpoints only handle HTTP
concerns (parsing, auth, status codes, responses).
"""

from fastapi import APIRouter, Body, Depends, File, HTTPException, Query, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from ..core.auth import require_admin_role
from ..models.monster import Monster
from ..models.user import User
from ..services import ddb_monster_art
from ..services.aurora_monster_catalog import AuroraMonsterCatalogService
from ..services.fc5_monster_catalog import Fc5MonsterCatalogService
from ..services.monster_service import (
    MonsterNotFoundError,
    MonsterService,
    MonsterValidationError,
    attach_art_to_library,
    remove_monster_image,
    resolve_monster,
    resolve_monster_image_path,
    save_monster_image,
    serialize_aurora_entry,
    serialize_fc5_entry,
)

router = APIRouter()


class MonsterArtPreviewRequest(BaseModel):
    name: str = Field(min_length=1)


class MonsterArtApplyRequest(BaseModel):
    name: str = Field(min_length=1)
    preview_path: str | None = Field(default=None, alias="previewPath")
    save_to_library: bool = Field(default=True, alias="saveToLibrary")

    model_config = {"populate_by_name": True}


@router.get("", status_code=200)
async def list_monsters() -> list[Monster]:
    try:
        service = MonsterService()
        return service.load_monsters()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.get("/catalog/status", status_code=200)
async def aurora_monster_catalog_status() -> dict[str, bool | int]:
    service = AuroraMonsterCatalogService()
    available = service.is_available()
    count = len(service.list_creatures() or []) if available else 0
    return {"available": available, "count": count}


@router.get("/catalog", status_code=200)
async def list_aurora_monster_catalog(
    q: str | None = Query(default=None, description="Filter by name, id, or source"),
) -> list[dict]:
    service = AuroraMonsterCatalogService()
    entries = service.list_creatures(q)
    if entries is None:
        raise HTTPException(
            status_code=503,
            detail="Aurora monster catalog unavailable (AURORA_ELEMENTS_ROOT not configured)",
        )
    return [serialize_aurora_entry(e) for e in entries]


@router.get("/catalog/{creature_id}", status_code=200)
async def get_aurora_monster_catalog_detail(creature_id: str) -> dict:
    service = AuroraMonsterCatalogService()
    if not service.is_available():
        raise HTTPException(
            status_code=503,
            detail="Aurora monster catalog unavailable (AURORA_ELEMENTS_ROOT not configured)",
        )
    monster = service.get_creature_monster(creature_id)
    if monster is None:
        raise HTTPException(
            status_code=404, detail=f"Aurora creature '{creature_id}' not found"
        )
    return monster


@router.get("/fc5/status", status_code=200)
async def fc5_monster_catalog_status() -> dict[str, bool | int]:
    service = Fc5MonsterCatalogService()
    available = service.is_available()
    if not available:
        return {"available": False, "count": 0}
    entries = service.list_creatures(limit=None) or []
    return {"available": True, "count": len(entries)}


@router.get("/fc5", status_code=200)
async def list_fc5_monster_catalog(
    q: str | None = Query(
        default=None, description="Filter by name, id, type, or source"
    ),
    limit: int = Query(default=200, ge=1, le=20000),
) -> list[dict]:
    service = Fc5MonsterCatalogService()
    entries = service.list_creatures(q, limit=limit)
    if entries is None:
        raise HTTPException(
            status_code=503,
            detail="FC5 monster catalog unavailable (FC5_ROOT not configured)",
        )
    return [serialize_fc5_entry(e) for e in entries]


@router.get("/fc5/{creature_id}", status_code=200)
async def get_fc5_monster_catalog_detail(creature_id: str) -> dict:
    service = Fc5MonsterCatalogService()
    if not service.is_available():
        raise HTTPException(
            status_code=503,
            detail="FC5 monster catalog unavailable (FC5_ROOT not configured)",
        )
    monster = service.get_creature_monster(creature_id)
    if monster is None:
        raise HTTPException(
            status_code=404, detail=f"FC5 creature '{creature_id}' not found"
        )
    return monster


@router.get("/image/{image_path:path}")
async def get_monster_image(image_path: str) -> FileResponse:
    """Serve local monster art publicly for the player table hub."""
    try:
        file_path = resolve_monster_image_path(image_path)
    except MonsterValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    if not file_path.is_file():
        raise HTTPException(status_code=404, detail="Image not found")
    return FileResponse(file_path)


@router.post("/art/preview", status_code=200)
async def preview_monster_art(
    body: MonsterArtPreviewRequest,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Fetch D&D Beyond art into a temp preview file (admin, BYO)."""
    try:
        return await run_in_threadpool(ddb_monster_art.save_preview, body.name)
    except ddb_monster_art.DdbArtError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e)) from e


@router.post("/art/apply", status_code=200)
async def apply_monster_art(
    body: MonsterArtApplyRequest,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Promote preview (or re-fetch) to stable art and optionally update library."""
    try:
        result = await run_in_threadpool(
            ddb_monster_art.apply_art, body.name, preview_path=body.preview_path
        )
    except ddb_monster_art.DdbArtError as e:
        raise HTTPException(status_code=e.status_code, detail=str(e)) from e

    if body.save_to_library:
        attach_art_to_library(body.name, result["image_path"])

    return result


@router.post("/{monster_name}/image", status_code=200)
async def upload_monster_image(
    monster_name: str,
    file: UploadFile = File(...),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Upload art for a local library monster and set image_path."""
    try:
        return save_monster_image(monster_name, file.filename, await file.read())
    except MonsterValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except MonsterNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e


@router.delete("/{monster_name}/image", status_code=200)
async def delete_monster_image(
    monster_name: str,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Remove art from a local library monster."""
    try:
        return remove_monster_image(monster_name)
    except MonsterValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except MonsterNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e


@router.get("/{monster_name}", status_code=200)
async def get_monster(monster_name: str) -> Monster | dict:
    try:
        return resolve_monster(monster_name)
    except MonsterNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.post("", status_code=201)
async def create_monster(monster: Monster = Body(...)) -> None:
    try:
        service = MonsterService()
        created = service.create_monster(monster)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e)) from e
    if not created:
        raise HTTPException(
            status_code=400, detail=f"Monster '{monster.name}' already exists"
        )
    return None


@router.put("/{monster_name}", status_code=204)
async def update_monster(monster_name: str, monster: Monster = Body(...)) -> None:
    try:
        service = MonsterService()
        updated = service.update_monster(monster_name, monster)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e)) from e
    if not updated:
        raise HTTPException(
            status_code=404, detail=f"Monster '{monster_name}' not found"
        )
    return None


@router.delete("/{monster_name}", status_code=204)
async def delete_monster(monster_name: str) -> None:
    try:
        service = MonsterService()
        deleted = service.delete_monster(monster_name)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e)) from e
    if not deleted:
        raise HTTPException(
            status_code=404, detail=f"Monster '{monster_name}' not found"
        )
    return None
