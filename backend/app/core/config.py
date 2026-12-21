from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_ROOT = Path(__file__).resolve().parents[2]

US_STATES: dict[str, str] = {
    "AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas",
    "CA": "California", "CO": "Colorado", "CT": "Connecticut", "DE": "Delaware",
    "DC": "District of Columbia", "FL": "Florida", "GA": "Georgia", "HI": "Hawaii",
    "ID": "Idaho", "IL": "Illinois", "IN": "Indiana", "IA": "Iowa",
    "KS": "Kansas", "KY": "Kentucky", "LA": "Louisiana", "ME": "Maine",
    "MD": "Maryland", "MA": "Massachusetts", "MI": "Michigan", "MN": "Minnesota",
    "MS": "Mississippi", "MO": "Missouri", "MT": "Montana", "NE": "Nebraska",
    "NV": "Nevada", "NH": "New Hampshire", "NJ": "New Jersey", "NM": "New Mexico",
    "NY": "New York", "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio",
    "OK": "Oklahoma", "OR": "Oregon", "PA": "Pennsylvania", "RI": "Rhode Island",
    "SC": "South Carolina", "SD": "South Dakota", "TN": "Tennessee", "TX": "Texas",
    "UT": "Utah", "VT": "Vermont", "VA": "Virginia", "WA": "Washington",
    "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming",
}

US_TIMEZONES: list[str] = [
    "America/New_York",
    "America/Chicago",
    "America/Denver",
    "America/Los_Angeles",
    "America/Anchorage",
    "Pacific/Honolulu",
]

ALLOWED_NON_CONTROLLED_CONDITIONS: list[str] = [
    "Cold & Flu",
    "Skin Rashes & Dermatology",
    "Allergies & Sinus",
    "Urinary Tract Infection (UTI)",
    "Routine Non-Controlled Refill",
    "Mild Digestive & GI Care",
    "Pink Eye & Minor Ear Care",
]

SUPPORTED_LANGUAGES: list[str] = ["English"]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(BACKEND_ROOT / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    APP_NAME: str = "US Telemedicine API"
    ENVIRONMENT: str = "development"
    API_V1_PREFIX: str = "/api/v1"

    DATABASE_URL: str = "postgresql+psycopg2://us_telemed_user:us_telemed_dev_password@localhost:5434/us_telemedicine"
    REDIS_URL: str = "redis://localhost:6381/0"

    JWT_SECRET_KEY: str = "us-telemed-local-dev-secret-key-change-in-prod-64chars-9f8e7d6c"
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60
    HIPAA_IDLE_TIMEOUT_MINUTES: int = 15
    HIPAA_WARNING_MINUTE: int = 13
    NOSHOW_GRACE_MINUTES: int = 15

    GEMINI_API_KEY: str = ""
    GEMINI_MODEL: str = "gemini-3.5-flash-lite"

    STRIPE_SECRET_KEY: str = "sk_test_local_mock"
    STRIPE_WEBHOOK_SECRET: str = "whsec_local_mock"

    VIDEO_PROVIDER: str = "jitsi"
    VIDEO_BASE_URL: str = "https://meet.jit.si"
    FRONTEND_ORIGIN: str = "http://localhost:5173"
    ADMIN_INTERNAL_PREFIX: str = "/internal-admin"

    RETELL_API_KEY: str = ""
    RETELL_AGENT_ID: str = ""
    RETELL_FROM_NUMBER: str = ""
    RETELL_WEBHOOK_SECRET: str = ""

    SMTP_HOST: str = ""
    SMTP_PORT: int = 587
    SMTP_USER: str = ""
    SMTP_PASSWORD: str = ""
    SMTP_FROM_EMAIL: str = "no-reply@ustelemed.com"
    SMTP_USE_TLS: bool = True

    UPLOAD_ROOT: Path = BACKEND_ROOT / "uploads"
    MAX_UPLOAD_BYTES: int = 10 * 1024 * 1024  # 10 MB
    PLATFORM_COMMISSION_RATE: float = 0.15
    DEFAULT_LIVE_VIDEO_FEE_USD: float = 69.00
    DEFAULT_ASYNC_EXPRESS_FEE_USD: float = 29.00


settings = Settings()