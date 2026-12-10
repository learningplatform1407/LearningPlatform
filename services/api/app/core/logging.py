import logging

from app.core.config import settings

# Left at the app's level these narrate every TLS handshake, every header and
# every body chunk at DEBUG. That buries our own lines, and it is not free:
# each one is a synchronous write on the request path, and page images are
# served through this stack.
_QUIET_IN_DEBUG = ("httpx", "httpcore", "urllib3")


def configure_logging() -> None:
    level = logging.DEBUG if settings.app_env == "development" else logging.INFO
    logging.basicConfig(
        level=level,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    for name in _QUIET_IN_DEBUG:
        logging.getLogger(name).setLevel(logging.WARNING)
