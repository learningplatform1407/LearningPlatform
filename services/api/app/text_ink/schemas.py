from pydantic import BaseModel, Field

from app.notebook.schemas import StrokePoint


class TextStroke(BaseModel):
    """A stroke on the Text sheet. `points` are relative to the top-left of
    block `block_index`, in fractions of the sheet's width (so y can run
    past 1, or below 0 when the pen moved up out of the block it started
    in); `width` is in the same unit."""

    block_index: int = Field(ge=0)
    color: str = Field(max_length=32)
    width: float = Field(gt=0, le=0.2)
    points: list[StrokePoint] = Field(min_length=1, max_length=5000)


class LessonTextInkResponse(BaseModel):
    strokes: list[TextStroke]


class LessonTextInkUpdateRequest(BaseModel):
    strokes: list[TextStroke] = Field(max_length=2000)
