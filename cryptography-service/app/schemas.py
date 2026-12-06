from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, model_validator

EvaluationID = Literal['conformance', 'timing', 'memory-safety', 'robustness', 'secret-handling', 'hardware-security']


class Evaluation(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    tests: list[EvaluationID] = Field(min_length=1, max_length=6)
    samplesPerClass: int = Field(ge=64, le=2000)
    robustnessCases: int = Field(ge=8, le=128)
    environment: Literal['local-reviewed-worker']

    @model_validator(mode='after')
    def unique_tests(self):
        if len(set(self.tests)) != len(self.tests):
            raise ValueError('Duplicate security evaluators')
        return self


class Profiling(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    mode: Literal["standard", "hardware", "memory"] = "standard"
    hardwareTarget: Literal["counters", "energy"] | None = None
    cpu: int | None = Field(default=None, ge=0, le=4095)

    @model_validator(mode="after")
    def coherent_mode(self):
        if (self.mode == "hardware") != (self.hardwareTarget is not None):
            raise ValueError("Select exactly one hardware target in hardware mode")
        return self


class Protocol(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    kind: Literal['tls', 'key-establishment']
    scenario: Literal['single', 'repeated', 'concurrent', 'resumed', 'transfer']
    groups: list[str] = Field(max_length=5)
    baseline: str = Field(max_length=100)
    authentication: Literal['rsa', 'ecdsa', 'ed25519', 'none']
    network: Literal['loopback']
    payloadBytes: int = Field(ge=1, le=262144)
    connections: int = Field(ge=1, le=32)
    concurrency: int = Field(ge=1, le=8)
    resources: bool


class Configuration(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    implementationIds: list[str] = Field(max_length=16)
    baselineImplementationId: str | None = None
    operations: list[str] = Field(max_length=8)
    warmup: int = Field(default=10, ge=0, le=100000)
    iterations: int = Field(default=100, ge=1, le=100000)
    repetitions: int = Field(default=1, ge=1, le=30)
    messageSizes: list[int] = Field(default_factory=list, max_length=16)
    randomizeOrder: bool = False
    inputSeed: int = Field(default=42, ge=0, le=2147483647)
    timeoutSeconds: int = Field(default=120, ge=1, le=600)
    profiling: Profiling | None = None
    evaluation: Evaluation | None = None
    protocol: Protocol | None = None

    @model_validator(mode='after')
    def require_operations(self):
        if not (self.protocol and self.protocol.kind == 'tls') and (not self.implementationIds or not self.operations):
            raise ValueError('Implementations and operations are required')
        return self


class JobInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    id: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")
    experimentType: Literal["benchmark", "security", "protocol"]
    configuration: Configuration
    approvedAdapters: dict[str, str] = Field(default_factory=dict, max_length=8)

    @model_validator(mode='after')
    def evaluation_type(self):
        if self.configuration.evaluation and self.experimentType != 'security':
            raise ValueError('Evaluators require a security experiment')
        if (self.configuration.protocol is not None) != (self.experimentType == 'protocol'):
            raise ValueError('Protocol settings require a protocol experiment')
        return self
