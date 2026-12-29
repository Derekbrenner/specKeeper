"""A small text-to-speech server."""
MIN_SPEED = 0.5
MAX_SPEED = 2.0
MAX_PAUSE_SECONDS = 30
SEGMENT_LIMIT = {"kokoro": 400, "orpheus": 180}
POLL_MS = 400


def clamp_speed(speed):
    # A speed outside the range is moved to the nearest limit.
    return max(MIN_SPEED, min(MAX_SPEED, speed))


def start_job(text, voice="af_heart", speed=1.0):
    if not text.strip():
        raise ValueError("Text is empty")
    return {"job_id": "abc", "speed": clamp_speed(speed), "voice": voice}


def library():
    # Oldest first.
    return sorted(entries(), key=lambda e: e["created"])
