"""
Backup routes: admin-only export and import of the full SpellTable archive.

Archive building/restoration logic lives in ``app/services/backup_service.py``;
these endpoints only handle HTTP concerns (parsing, auth, responses).
"""

import os
import tempfile
from typing import Any

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    UploadFile,
)
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from loguru import logger
from sqlalchemy.orm import Session

from ..core.auth import require_admin_role
from ..core.database import get_db
from ..models.user import User
from ..services.backup_service import (
    BackupOptions,
    UnsafeBackupPathError,
    create_backup_zip,
    import_backup_archive,
    remove_file,
)

router = APIRouter()


async def _save_uploaded_file_async(
    backup_file: UploadFile, temp_dir: str
) -> tuple[str, int]:
    """Save the uploaded file to temp directory and return path and size."""
    zip_path = os.path.join(temp_dir, "backup.zip")
    logger.info(f"Saving uploaded file to {zip_path}")

    content = await backup_file.read()
    with open(zip_path, "wb") as f:
        f.write(content)

    file_size = os.path.getsize(zip_path)
    logger.info(f"Backup file size: {file_size / 1024:.2f} KB")
    return zip_path, file_size


@router.get("/export")
async def export_backup(
    background_tasks: BackgroundTasks,
    maps: bool = Query(True),
    scenes: bool = Query(True),
    audio: bool = Query(True),
    campaigns: bool = Query(True),
    diary: bool = Query(True),
    users: bool = Query(True),
    include_folders: list[str] | None = Query(None),
    _admin: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
) -> FileResponse:
    """
    Export selected content (maps, scenes, audio, campaigns, and/or diary) as a zip backup.

    Args:
        background_tasks: Background tasks for cleanup
        maps: Whether to include maps in the backup
        scenes: Whether to include scenes in the backup
        audio: Whether to include audio in the backup
        campaigns: Whether to include campaign data in the backup
        diary: Whether to include diary content (notes and images) in the backup
        users: Whether to include user data in the backup
        include_folders: Optional list of folder names to include
        db: Database session

    Returns:
        FileResponse with the generated zip file
    """
    # Convert the query parameters to a BackupOptions object
    options = BackupOptions(
        maps=maps,
        scenes=scenes,
        audio=audio,
        campaigns=campaigns,
        diary=diary,
        users=users,
        include_folders=include_folders,
    )

    zip_path: str | None = None
    try:
        # Create a temporary file for the zip
        with tempfile.NamedTemporaryFile(delete=False, suffix=".zip") as tmp_file:
            zip_path = tmp_file.name

        logger.info(f"Creating backup zip file at {zip_path}")

        await run_in_threadpool(create_backup_zip, zip_path, options, db)

        logger.info(
            f"Backup zip file created successfully, size: {os.path.getsize(zip_path)} bytes"
        )

        # Schedule the file to be deleted after it's sent
        background_tasks.add_task(remove_file, zip_path)

        return FileResponse(
            path=zip_path,
            filename="spelltable_backup.zip",
            media_type="application/zip",
        )

    except Exception as e:
        # Clean up the temp file if something goes wrong
        if zip_path:
            try:
                os.unlink(zip_path)
            except OSError:
                pass
        logger.exception(f"Error creating backup: {str(e)}")
        raise HTTPException(
            status_code=500, detail=f"Error creating backup: {str(e)}"
        ) from e


@router.post("/import")
async def import_backup(
    backup_file: UploadFile = File(...),
    maps: bool = Form(True),
    scenes: bool = Form(True),
    audio: bool = Form(True),
    campaigns: bool = Form(True),
    diary: bool = Form(True),
    users: bool = Form(True),
    _admin: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """
    Import a backup file with selected options.

    Args:
        backup_file: The backup file to import
        maps: Whether to import maps
        scenes: Whether to import scenes
        audio: Whether to import audio
        campaigns: Whether to import campaign data
        diary: Whether to import diary content
        users: Whether to import user data
        db: Database session

    Returns:
        Dictionary with import status
    """
    if not backup_file.filename.endswith(".zip"):
        raise HTTPException(status_code=400, detail="Backup file must be a ZIP file")

    options = {
        "maps": maps,
        "scenes": scenes,
        "audio": audio,
        "campaigns": campaigns,
        "diary": diary,
        "users": users,
    }

    try:
        # Create temporary directory for extraction
        with tempfile.TemporaryDirectory() as temp_dir:
            logger.info(f"Created temporary directory: {temp_dir}")

            # Save uploaded file
            zip_path, _ = await _save_uploaded_file_async(backup_file, temp_dir)

            stats = await run_in_threadpool(
                import_backup_archive, zip_path, temp_dir, options, db
            )

        return {
            "message": "Backup imported successfully",
            "extracted_files": stats.extracted_files,
            "processed_files": stats.processed_files,
            "total_size": stats.total_size,
        }

    except UnsafeBackupPathError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except HTTPException:
        raise
    except Exception as e:
        logger.exception(f"Error importing backup: {str(e)}")
        raise HTTPException(
            status_code=500, detail=f"Error importing backup: {str(e)}"
        ) from e
