import os
from dataclasses import dataclass

ENGINE_VERSION = "5.0.0"
METHODOLOGY_VERSION = "case-process-v3"


def integer(name: str, default: int, maximum: int) -> int:
    try:
        value = int(os.getenv(name, str(default)))
        return min(value, maximum) if value > 0 else default
    except ValueError:
        return default


@dataclass(frozen=True)
class Settings:
    token: str
    max_iterations: int = 10000
    max_repetitions: int = 10
    max_cases: int = 128
    max_samples: int = 100000
    timeout_seconds: int = 120
    max_result_bytes: int = 10485760
    max_workers: int = 1
    max_jobs: int = 32


def settings() -> Settings:
    return Settings(
        token=os.getenv("CRYPTO_SERVICE_TOKEN", ""),
        max_iterations=integer("CRYPTO_MAX_ITERATIONS", 10000, 100000),
        max_repetitions=integer("CRYPTO_MAX_REPETITIONS", 10, 30),
        max_cases=integer("CRYPTO_MAX_CASES", 128, 512),
        max_samples=integer("CRYPTO_MAX_SAMPLES", 100000, 200000),
        timeout_seconds=max(1, integer("CRYPTO_JOB_TIMEOUT_MS", 120000, 600000) // 1000),
        max_result_bytes=integer("CRYPTO_MAX_RESULT_BYTES", 10485760, 10485760),
        max_workers=integer("CRYPTO_MAX_CONCURRENT_JOBS", 1, 4),
    )
