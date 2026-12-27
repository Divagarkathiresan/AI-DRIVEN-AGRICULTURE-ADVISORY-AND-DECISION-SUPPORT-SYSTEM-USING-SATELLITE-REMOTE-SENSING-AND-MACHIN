import logging
import os
from threading import Lock

import ee


logger = logging.getLogger(__name__)
_initialize_lock = Lock()
_initialized = False


def initialize_gee():
    global _initialized
    with _initialize_lock:
        if not _initialized:
            try:
                ee.Initialize(project=os.getenv("EE_PROJECT_ID", "smart-agriculture-ai-503703"))
                _initialized = True
            except Exception:
                # Not remembered, so a brief outage does not last until a restart.
                logger.warning("Earth Engine initialization failed", exc_info=True)
        return _initialized
