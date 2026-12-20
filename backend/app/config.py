from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    data_dir: Path = Path("/data")
    static_dir: Path = Path("/app/static")
    samples_dir: Path = Path(__file__).resolve().parent / "core" / "samples"

    # Gemeinsamer Groq API-Key für alle Accounts
    groq_api_key: str = ""
    groq_model: str = "qwen/qwen3.8-27b"
    groq_api_base_url: str = "https://api.groq.com/openai/v1"
    groq_timeout_seconds: int = 60

    # Accounts & Schutz
    session_secret: str = ""
    registration_code: str = "schule2026"
    ai_max_requests_per_hour: int = 30

    max_upload_mb: int = 15

    @property
    def db_path(self) -> Path:
        return self.data_dir / "noten.db"

    @property
    def snippets_dir(self) -> Path:
        return self.data_dir / "snippets"

    @property
    def audio_cache_dir(self) -> Path:
        return self.data_dir / "audio_cache"

    @property
    def groq_configured(self) -> bool:
        return bool(self.groq_api_key and self.groq_api_key.strip())

    @property
    def registration_code_required(self) -> bool:
        return bool(self.registration_code and self.registration_code.strip())

    def ensure_dirs(self) -> None:
        for d in (
            self.data_dir,
            self.snippets_dir,
            self.audio_cache_dir,
            self.samples_dir,
        ):
            d.mkdir(parents=True, exist_ok=True)


settings = Settings()
