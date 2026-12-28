from pathlib import Path

import uvicorn


if __name__ == "__main__":
    uvicorn.run("app.main:app", port=8000, reload=True, reload_dirs=[str(Path(__file__).resolve().parent)])
