import logging
import os
from threading import Lock, local

import ee
import httplib2


logger = logging.getLogger(__name__)
_initialize_lock = Lock()
_initialized = False
EE_TIMEOUT_SECONDS = 30


class EarthEngineTransport:
    def __init__(self):
        self._threads = local()

    def request(self, *args, **kwargs):
        if not hasattr(self._threads, "http"):
            self._threads.http = httplib2.Http(timeout=EE_TIMEOUT_SECONDS)
        return self._threads.http.request(*args, **kwargs)


def initialize_gee():
    global _initialized
    with _initialize_lock:
        if not _initialized:
            try:
                ee.data.setMaxRetries(0)
                ee.Initialize(
                    project=os.getenv("EE_PROJECT_ID", "smart-agriculture-ai-503703"),
                    http_transport=EarthEngineTransport(),
                )
                _initialized = True
            except Exception:
                # Not remembered, so a brief outage does not last until a restart.
                logger.warning("Earth Engine initialization failed", exc_info=True)
        return _initialized
