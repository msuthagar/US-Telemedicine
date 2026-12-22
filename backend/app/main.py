from contextlib import asynccontextmanager
from apscheduler.schedulers.background import BackgroundScheduler
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from app.core.config import (
    ALLOWED_NON_CONTROLLED_CONDITIONS,
    SUPPORTED_LANGUAGES,
    US_STATES,
    US_TIMEZONES,
    settings,
)
from app.core.database import Base, SessionLocal, check_db_connection, check_redis_connection, engine
from app.core.seed import ensure_v2_demo_data, seed_demo_data
from app.routers import admin, appointments, auth, doctors, patients, retell, tickets
from app.services.noshow_service import sweep_expired_waiting_room_appointments

scheduler = BackgroundScheduler()


def _scheduled_noshow_sweep():
    db = SessionLocal()
    try:
        sweep_expired_waiting_room_appointments(db)
    except Exception:
        pass
    finally:
        db.close()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    Base.metadata.create_all(bind=engine)
    # Safe additive migration for existing local Postgres/SQLite tables
    with engine.begin() as conn:
        for stmt in (
            "ALTER TABLE patient_lab_reports ADD COLUMN IF NOT EXISTS document_type VARCHAR(48) NOT NULL DEFAULT 'Lab Report'",
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT TRUE",
            "ALTER TABLE retell_call_logs ADD COLUMN IF NOT EXISTS cost_usd NUMERIC(10, 4) NOT NULL DEFAULT 0.0000",
            "UPDATE patient_profiles SET preferred_language = 'English' WHERE preferred_language IS DISTINCT FROM 'English'",
            "UPDATE appointments SET preferred_language = 'English' WHERE preferred_language IS DISTINCT FROM 'English'",
        ):
            try:
                conn.execute(text(stmt))
            except Exception:
                pass

    db = SessionLocal()
    try:
        seed_demo_data(db)
        ensure_v2_demo_data(db)
    finally:
        db.close()

    if not scheduler.running:
        scheduler.add_job(_scheduled_noshow_sweep, "interval", seconds=30, id="noshow_15min_sweep", replace_existing=True)
        scheduler.start()
    yield
    if scheduler.running:
        scheduler.shutdown(wait=False)


app = FastAPI(
    title=settings.APP_NAME,
    version="1.1.0",
    description="US Telemedicine — 50-State HIPAA-Ready Marketplace, Clinical Workspace & Retell AI Reception",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        settings.FRONTEND_ORIGIN,
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:3000",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def hipaa_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Cache-Control"] = "no-store, max-age=0"
    response.headers["Permissions-Policy"] = "geolocation=(), interest-cohort=()"
    return response


app.include_router(auth.router, prefix=settings.API_V1_PREFIX)
app.include_router(doctors.router, prefix=settings.API_V1_PREFIX)
app.include_router(patients.router, prefix=settings.API_V1_PREFIX)
app.include_router(appointments.router, prefix=settings.API_V1_PREFIX)
app.include_router(admin.router, prefix=settings.API_V1_PREFIX)
app.include_router(retell.router, prefix=settings.API_V1_PREFIX)
app.include_router(tickets.router, prefix=settings.API_V1_PREFIX)


@app.get("/health")
def health():
    return {
        "status": "ok",
        "service": settings.APP_NAME,
        "postgres": check_db_connection(),
        "redis": check_redis_connection(),
    }


@app.get(f"{settings.API_V1_PREFIX}/meta/constants")
def get_us_constants():
    return {
        "us_states": [{"code": k, "name": v} for k, v in sorted(US_STATES.items())],
        "us_timezones": US_TIMEZONES,
        "allowed_conditions": ALLOWED_NON_CONTROLLED_CONDITIONS,
        "supported_languages": SUPPORTED_LANGUAGES,
        "default_live_video_fee_usd": settings.DEFAULT_LIVE_VIDEO_FEE_USD,
        "default_async_express_fee_usd": settings.DEFAULT_ASYNC_EXPRESS_FEE_USD,
        "hipaa_idle_timeout_minutes": settings.HIPAA_IDLE_TIMEOUT_MINUTES,
        "hipaa_warning_minute": settings.HIPAA_WARNING_MINUTE,
        "noshow_grace_minutes": settings.NOSHOW_GRACE_MINUTES,
        "admin_internal_prefix": settings.ADMIN_INTERNAL_PREFIX,
    }
