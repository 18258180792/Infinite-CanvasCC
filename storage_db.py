import json
import os
import sqlite3
import threading
import time
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

_INIT_LOCK = threading.Lock()
_INITIALIZED_DBS: set = set()


def resolve_studio_db_path(data_dir: str, canvas_dir: str) -> str:
    """Resolve SQLite store path dynamically so test patches on CANVAS_DIR stay isolated."""
    abs_data = os.path.abspath(data_dir or ".")
    abs_canvas = os.path.abspath(canvas_dir or ".")
    try:
        under_data = os.path.commonpath([abs_data, abs_canvas]) == abs_data
    except ValueError:
        under_data = False
    base = abs_data if under_data else (os.path.dirname(abs_canvas) or abs_data)
    return os.path.join(base, "studio_store.db")


def _connect(db_path: str) -> sqlite3.Connection:
    os.makedirs(os.path.dirname(os.path.abspath(db_path)), exist_ok=True)
    conn = sqlite3.connect(db_path, timeout=5.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=5000;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    return conn


def ensure_schema(db_path: str) -> None:
    abs_path = os.path.abspath(db_path)
    if abs_path in _INITIALIZED_DBS and os.path.exists(abs_path):
        return
    with _INIT_LOCK:
        if abs_path in _INITIALIZED_DBS and os.path.exists(abs_path):
            return
        conn = _connect(abs_path)
        try:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS canvas_meta (
                    id TEXT PRIMARY KEY,
                    filename TEXT NOT NULL,
                    mtime_ns INTEGER NOT NULL,
                    file_size INTEGER NOT NULL,
                    deleted_at INTEGER NOT NULL DEFAULT 0,
                    pinned INTEGER NOT NULL DEFAULT 0,
                    project TEXT NOT NULL DEFAULT 'default',
                    updated_at INTEGER NOT NULL DEFAULT 0,
                    record_json TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_canvas_meta_query
                    ON canvas_meta (deleted_at, pinned, updated_at DESC);

                CREATE TABLE IF NOT EXISTS canvas_tasks (
                    id TEXT PRIMARY KEY,
                    type TEXT NOT NULL DEFAULT 'online-image',
                    status TEXT NOT NULL DEFAULT 'queued',
                    stage TEXT NOT NULL DEFAULT 'queued',
                    upstream_task_id TEXT NOT NULL DEFAULT '',
                    submit_id TEXT NOT NULL DEFAULT '',
                    kind TEXT NOT NULL DEFAULT '',
                    provider_id TEXT NOT NULL DEFAULT '',
                    model TEXT NOT NULL DEFAULT '',
                    prompt TEXT NOT NULL DEFAULT '',
                    canvas_id TEXT NOT NULL DEFAULT '',
                    error TEXT NOT NULL DEFAULT '',
                    status_code INTEGER NOT NULL DEFAULT 0,
                    message TEXT NOT NULL DEFAULT '',
                    created_at REAL NOT NULL DEFAULT 0,
                    updated_at REAL NOT NULL DEFAULT 0,
                    task_json TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_canvas_tasks_canvas_updated
                    ON canvas_tasks (canvas_id, updated_at DESC);
                CREATE INDEX IF NOT EXISTS idx_canvas_tasks_updated
                    ON canvas_tasks (updated_at DESC);

                CREATE TABLE IF NOT EXISTS media_blobs (
                    sha256 TEXT NOT NULL,
                    mount_key TEXT NOT NULL,
                    rel_url TEXT NOT NULL,
                    abs_path TEXT NOT NULL,
                    byte_size INTEGER NOT NULL DEFAULT 0,
                    width INTEGER NOT NULL DEFAULT 0,
                    height INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (sha256, mount_key)
                );

                CREATE TABLE IF NOT EXISTS agent_threads (
                    canvas_id TEXT PRIMARY KEY,
                    active_thread_id TEXT NOT NULL DEFAULT '',
                    threads_json TEXT NOT NULL DEFAULT '[]',
                    updated_at INTEGER NOT NULL DEFAULT 0
                );
                """
            )
            conn.commit()
            _INITIALIZED_DBS.add(abs_path)
        finally:
            conn.close()


def upsert_canvas_meta(
    db_path: str,
    filename: str,
    mtime_ns: int,
    file_size: int,
    record: Dict[str, Any],
) -> None:
    if not record or not record.get("id"):
        return
    ensure_schema(db_path)
    conn = _connect(db_path)
    try:
        conn.execute(
            """
            INSERT INTO canvas_meta (
                id, filename, mtime_ns, file_size, deleted_at, pinned, project, updated_at, record_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                filename=excluded.filename,
                mtime_ns=excluded.mtime_ns,
                file_size=excluded.file_size,
                deleted_at=excluded.deleted_at,
                pinned=excluded.pinned,
                project=excluded.project,
                updated_at=excluded.updated_at,
                record_json=excluded.record_json
            """,
            (
                str(record["id"]),
                str(filename),
                int(mtime_ns),
                int(file_size),
                int(record.get("deleted_at") or 0),
                1 if record.get("pinned") else 0,
                str(record.get("project") or "default"),
                int(record.get("updated_at") or record.get("created_at") or 0),
                json.dumps(record, ensure_ascii=False),
            ),
        )
        conn.commit()
    finally:
        conn.close()


def delete_canvas_meta(db_path: str, canvas_id: str) -> None:
    if not canvas_id:
        return
    ensure_schema(db_path)
    conn = _connect(db_path)
    try:
        conn.execute("DELETE FROM canvas_meta WHERE id = ?", (str(canvas_id),))
        conn.commit()
    finally:
        conn.close()


def sync_canvas_dir_index(
    db_path: str,
    canvas_dir: str,
    parse_file_fn: Callable[[str], Optional[Dict[str, Any]]],
    include_deleted: bool = False,
) -> List[Dict[str, Any]]:
    ensure_schema(db_path)
    if not os.path.isdir(canvas_dir):
        return []

    disk_entries: Dict[str, Tuple[str, int, int]] = {}
    with os.scandir(canvas_dir) as it:
        for entry in it:
            if not entry.name.endswith(".json") or not entry.is_file():
                continue
            try:
                st = entry.stat()
            except OSError:
                continue
            disk_entries[entry.name] = (entry.path, int(st.st_mtime_ns), int(st.st_size))

    conn = _connect(db_path)
    try:
        existing_rows = conn.execute(
            "SELECT id, filename, mtime_ns, file_size, deleted_at, record_json FROM canvas_meta"
        ).fetchall()
    finally:
        conn.close()

    by_filename = {row["filename"]: row for row in existing_rows}
    removed_filenames = [fn for fn in by_filename.keys() if fn not in disk_entries]

    results: List[Dict[str, Any]] = []
    upserts: List[Tuple[Any, ...]] = []
    for filename, (path, mtime_ns, file_size) in disk_entries.items():
        cached = by_filename.get(filename)
        if (
            cached is not None
            and int(cached["mtime_ns"]) == mtime_ns
            and int(cached["file_size"]) == file_size
        ):
            try:
                rec = json.loads(cached["record_json"])
                if not isinstance(rec, dict) or "preview_url" not in rec:
                    rec = None
            except Exception:
                rec = None
        else:
            rec = None

        if rec is None:
            rec = parse_file_fn(path)
            if not rec or not rec.get("id"):
                continue
            upserts.append(
                (
                    str(rec["id"]),
                    filename,
                    mtime_ns,
                    file_size,
                    int(rec.get("deleted_at") or 0),
                    1 if rec.get("pinned") else 0,
                    str(rec.get("project") or "default"),
                    int(rec.get("updated_at") or rec.get("created_at") or 0),
                    json.dumps(rec, ensure_ascii=False),
                )
            )

        is_deleted = bool(rec.get("deleted_at"))
        if include_deleted == is_deleted:
            results.append(rec)

    if removed_filenames or upserts:
        conn = _connect(db_path)
        try:
            if removed_filenames:
                conn.executemany(
                    "DELETE FROM canvas_meta WHERE filename = ?",
                    [(fn,) for fn in removed_filenames],
                )
            if upserts:
                conn.executemany(
                    """
                    INSERT INTO canvas_meta (
                        id, filename, mtime_ns, file_size, deleted_at, pinned, project, updated_at, record_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                        filename=excluded.filename,
                        mtime_ns=excluded.mtime_ns,
                        file_size=excluded.file_size,
                        deleted_at=excluded.deleted_at,
                        pinned=excluded.pinned,
                        project=excluded.project,
                        updated_at=excluded.updated_at,
                        record_json=excluded.record_json
                    """,
                    upserts,
                )
            conn.commit()
        finally:
            conn.close()
    return results


def upsert_task(db_path: str, task: Dict[str, Any]) -> None:
    tid = str((task or {}).get("id") or "").strip()
    if not tid:
        return
    ensure_schema(db_path)
    conn = _connect(db_path)
    try:
        conn.execute(
            """
            INSERT INTO canvas_tasks (
                id, type, status, stage, upstream_task_id, submit_id, kind,
                provider_id, model, prompt, canvas_id, error, status_code,
                message, created_at, updated_at, task_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                type=excluded.type,
                status=excluded.status,
                stage=excluded.stage,
                upstream_task_id=excluded.upstream_task_id,
                submit_id=excluded.submit_id,
                kind=excluded.kind,
                provider_id=excluded.provider_id,
                model=excluded.model,
                prompt=excluded.prompt,
                canvas_id=excluded.canvas_id,
                error=excluded.error,
                status_code=excluded.status_code,
                message=excluded.message,
                created_at=excluded.created_at,
                updated_at=excluded.updated_at,
                task_json=excluded.task_json
            """,
            (
                tid,
                str(task.get("type") or "online-image"),
                str(task.get("status") or "queued"),
                str(task.get("stage") or ""),
                str(task.get("upstream_task_id") or ""),
                str(task.get("submit_id") or ""),
                str(task.get("kind") or ""),
                str(task.get("provider_id") or ""),
                str(task.get("model") or ""),
                str(task.get("prompt") or "")[:240],
                str(task.get("canvas_id") or ""),
                str(task.get("error") or ""),
                int(task.get("status_code") or 0),
                str(task.get("message") or ""),
                float(task.get("created_at") or time.time()),
                float(task.get("updated_at") or time.time()),
                json.dumps(task, ensure_ascii=False),
            ),
        )
        conn.commit()
    finally:
        conn.close()


def get_task(db_path: str, task_id: str) -> Optional[Dict[str, Any]]:
    tid = str(task_id or "").strip()
    if not tid:
        return None
    ensure_schema(db_path)
    conn = _connect(db_path)
    try:
        row = conn.execute("SELECT task_json FROM canvas_tasks WHERE id = ?", (tid,)).fetchone()
        if not row:
            return None
        return json.loads(row["task_json"])
    except Exception:
        return None
    finally:
        conn.close()


def list_tasks(db_path: str, canvas_id: str = "", limit: int = 50) -> List[Dict[str, Any]]:
    ensure_schema(db_path)
    lim = max(1, min(500, int(limit or 50)))
    conn = _connect(db_path)
    try:
        if canvas_id:
            rows = conn.execute(
                "SELECT task_json FROM canvas_tasks WHERE canvas_id = ? ORDER BY updated_at DESC LIMIT ?",
                (str(canvas_id), lim),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT task_json FROM canvas_tasks ORDER BY updated_at DESC LIMIT ?",
                (lim,),
            ).fetchall()
        out: List[Dict[str, Any]] = []
        for row in rows:
            try:
                out.append(json.loads(row["task_json"]))
            except Exception:
                continue
        return out
    finally:
        conn.close()


def load_recent_tasks(db_path: str, max_age_sec: float = 86400.0, limit: int = 400) -> List[Dict[str, Any]]:
    ensure_schema(db_path)
    cutoff = time.time() - max(60.0, float(max_age_sec or 86400.0))
    conn = _connect(db_path)
    try:
        rows = conn.execute(
            "SELECT task_json FROM canvas_tasks WHERE updated_at >= ? ORDER BY updated_at DESC LIMIT ?",
            (cutoff, max(1, int(limit or 400))),
        ).fetchall()
        out: List[Dict[str, Any]] = []
        for row in rows:
            try:
                out.append(json.loads(row["task_json"]))
            except Exception:
                continue
        return out
    finally:
        conn.close()


def prune_tasks(db_path: str, cutoff_ts: float, max_items: int = 1000) -> int:
    ensure_schema(db_path)
    conn = _connect(db_path)
    try:
        stale_active_cutoff = min(float(cutoff_ts), time.time() - 7 * 86400.0)
        cur = conn.execute(
            """
            DELETE FROM canvas_tasks
            WHERE (status IN ('succeeded', 'failed', 'cancelled', 'canceled', 'jimeng_pending') AND updated_at < ?)
               OR (status IN ('running', 'queued') AND updated_at < ?)
            """,
            (float(cutoff_ts), stale_active_cutoff),
        )
        removed = cur.rowcount or 0
        total = conn.execute("SELECT COUNT(*) FROM canvas_tasks").fetchone()[0]
        if total > max_items:
            overflow = int(total - max_items)
            cur2 = conn.execute(
                """
                DELETE FROM canvas_tasks WHERE id IN (
                    SELECT id FROM canvas_tasks
                    WHERE status IN ('succeeded', 'failed', 'cancelled', 'canceled', 'jimeng_pending')
                    ORDER BY updated_at ASC LIMIT ?
                )
                """,
                (overflow,),
            )
            removed += cur2.rowcount or 0
        conn.commit()
        return removed
    finally:
        conn.close()


def lookup_media_blob(
    db_path: str,
    sha256_hex: str,
    mount_key: str,
    expected_dir: str = "",
) -> Optional[Dict[str, Any]]:
    if not sha256_hex or not mount_key:
        return None
    ensure_schema(db_path)
    conn = _connect(db_path)
    try:
        row = conn.execute(
            "SELECT rel_url, abs_path, byte_size, width, height FROM media_blobs WHERE sha256 = ? AND mount_key = ?",
            (sha256_hex, mount_key),
        ).fetchone()
        if not row:
            return None
        abs_path = str(row["abs_path"] or "")
        expected_size = int(row["byte_size"] or 0)
        if not abs_path or not os.path.isfile(abs_path):
            conn.execute(
                "DELETE FROM media_blobs WHERE sha256 = ? AND mount_key = ?",
                (sha256_hex, mount_key),
            )
            conn.commit()
            return None
        if expected_dir:
            try:
                base_dir = os.path.realpath(expected_dir)
                real_path = os.path.realpath(abs_path)
                if os.path.commonpath([base_dir, real_path]) != base_dir:
                    return None
            except ValueError:
                return None
        if expected_size > 0:
            try:
                if os.path.getsize(abs_path) != expected_size:
                    return None
            except OSError:
                return None
        return {
            "rel_url": str(row["rel_url"]),
            "abs_path": abs_path,
            "byte_size": expected_size,
            "width": int(row["width"] or 0),
            "height": int(row["height"] or 0),
        }
    finally:
        conn.close()


def record_media_blob(
    db_path: str,
    sha256_hex: str,
    mount_key: str,
    rel_url: str,
    abs_path: str,
    byte_size: int,
    width: int = 0,
    height: int = 0,
) -> None:
    if not sha256_hex or not mount_key or not rel_url or not abs_path:
        return
    ensure_schema(db_path)
    conn = _connect(db_path)
    try:
        conn.execute(
            """
            INSERT INTO media_blobs (sha256, mount_key, rel_url, abs_path, byte_size, width, height, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(sha256, mount_key) DO UPDATE SET
                rel_url=excluded.rel_url,
                abs_path=excluded.abs_path,
                byte_size=excluded.byte_size,
                width=excluded.width,
                height=excluded.height
            """,
            (
                sha256_hex,
                mount_key,
                str(rel_url),
                os.path.abspath(abs_path),
                int(byte_size),
                int(width or 0),
                int(height or 0),
                int(time.time() * 1000),
            ),
        )
        conn.commit()
    finally:
        conn.close()


def get_agent_threads(db_path: str, canvas_id: str) -> Dict[str, Any]:
    cid = str(canvas_id or "").strip()
    if not cid:
        return {"canvas_id": "", "active_thread_id": "", "threads": [], "updated_at": 0}
    ensure_schema(db_path)
    conn = _connect(db_path)
    try:
        row = conn.execute(
            "SELECT active_thread_id, threads_json, updated_at FROM agent_threads WHERE canvas_id = ?",
            (cid,),
        ).fetchone()
        if not row:
            return {"canvas_id": cid, "active_thread_id": "", "threads": [], "updated_at": 0}
        try:
            threads = json.loads(row["threads_json"])
            if not isinstance(threads, list):
                threads = []
        except Exception:
            threads = []
        return {
            "canvas_id": cid,
            "active_thread_id": str(row["active_thread_id"] or ""),
            "threads": threads,
            "updated_at": int(row["updated_at"] or 0),
        }
    finally:
        conn.close()


def save_agent_threads(
    db_path: str,
    canvas_id: str,
    active_thread_id: str,
    threads: List[Dict[str, Any]],
) -> Dict[str, Any]:
    cid = str(canvas_id or "").strip()
    if not cid:
        return {"canvas_id": "", "active_thread_id": "", "threads": [], "updated_at": 0}
    ensure_schema(db_path)
    now_ts = int(time.time() * 1000)
    safe_threads = threads[-40:] if isinstance(threads, list) else []
    conn = _connect(db_path)
    try:
        conn.execute(
            """
            INSERT INTO agent_threads (canvas_id, active_thread_id, threads_json, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(canvas_id) DO UPDATE SET
                active_thread_id=excluded.active_thread_id,
                threads_json=excluded.threads_json,
                updated_at=excluded.updated_at
            """,
            (
                cid,
                str(active_thread_id or ""),
                json.dumps(safe_threads, ensure_ascii=False),
                now_ts,
            ),
        )
        conn.commit()
        return {
            "canvas_id": cid,
            "active_thread_id": str(active_thread_id or ""),
            "threads": safe_threads,
            "updated_at": now_ts,
        }
    finally:
        conn.close()
