from datetime import datetime
from typing import Literal
import uuid
from pydantic import BaseModel, Field, field_validator


DurationBase = Literal[1, 2, 4, 8, 16, 32]
PlaybackMode = Literal["clap", "piano"]
StaffType = Literal["rhythm_1line", "treble_5line", "bass_5line"]
BarStatus = Literal["playable", "empty_bar", "incomplete", "overflow"]
EmptyBarBehavior = Literal["metronome_click", "silent_beats"]
FolderColor = Literal["green", "yellow", "coral", "blue", "lavender"]


class FolderOut(BaseModel):
    id: str
    name: str
    color: FolderColor
    created_at: datetime


class FolderCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    color: FolderColor = "green"


class FolderUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    color: FolderColor | None = None


class UserOut(BaseModel):
    id: str
    username: str
    display_name: str
    created_at: datetime


class AuthLoginRequest(BaseModel):
    username: str = Field(min_length=2, max_length=64)
    password: str = Field(min_length=1, max_length=128)


class AuthRegisterRequest(BaseModel):
    username: str = Field(min_length=2, max_length=64)
    password: str = Field(min_length=3, max_length=128)
    registration_code: str = ""


class AuthMeOut(BaseModel):
    user: UserOut | None
    registration_code_required: bool


class TimeSignature(BaseModel):
    numerator: int = Field(default=4, ge=1, le=16)
    denominator: Literal[2, 4, 8, 16] = 4


class TupletSpec(BaseModel):
    actual: int = Field(default=3, ge=2, le=12)
    normal: int = Field(default=2, ge=1, le=12)


class MusicEvent(BaseModel):
    id: str = Field(default_factory=lambda: uuid.uuid4().hex[:10])
    kind: Literal["note", "rest"] = "note"
    duration_base: DurationBase = 4
    dots: int = Field(default=0, ge=0, le=2)
    tuplet: TupletSpec | None = None
    pitches: list[int] = Field(default_factory=list)
    pitch_names: list[str] = Field(default_factory=list)
    tie_to_next: bool = False
    accent: bool = False
    lyric: str | None = None

    @field_validator("pitches")
    @classmethod
    def _validate_pitches(cls, v: list[int]) -> list[int]:
        for p in v:
            if not (21 <= p <= 108):
                raise ValueError(f"MIDI-Tonhöhe {p} außerhalb (21..108)")
        return v


class Bar(BaseModel):
    bar_number: int = Field(default=1, ge=1)
    status: BarStatus = "empty_bar"
    is_anacrusis: bool = False
    time_signature_override: TimeSignature | None = None
    repeat_start: bool = False
    repeat_end: bool = False
    repeat_count: int = Field(default=2, ge=2, le=4)
    validation_message: str | None = None
    events: list[MusicEvent] = Field(default_factory=list)


class SnippetOut(BaseModel):
    id: str
    folder_id: str | None = None
    title: str
    image_url: str | None = None
    playback_mode: PlaybackMode
    staff_type: StaffType
    key_signature: str
    time_signature: TimeSignature
    bpm: int
    count_in_bars: int
    empty_bar_behavior: EmptyBarBehavior
    warnings: list[str] = Field(default_factory=list)
    render_hash: str
    bars: list[Bar]
    created_at: datetime
    updated_at: datetime


class SnippetUpdate(BaseModel):
    folder_id: str | None = None
    title: str | None = None
    playback_mode: PlaybackMode | None = None
    staff_type: StaffType | None = None
    key_signature: str | None = None
    time_signature: TimeSignature | None = None
    bpm: int | None = Field(default=None, ge=30, le=240)
    count_in_bars: int | None = Field(default=None, ge=0, le=2)
    empty_bar_behavior: EmptyBarBehavior | None = None
    bars: list[Bar] | None = None


class SystemConfigOut(BaseModel):
    groq_configured: bool
    groq_model: str
    registration_code_required: bool
    max_upload_mb: int
