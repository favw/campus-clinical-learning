"""FastAPI app. Run: uv run uvicorn backend.app.main:app --reload"""

import os

from dotenv import load_dotenv
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from backend.app.api.routes import router
from backend.app.patient.llm import LLMError

load_dotenv()

app = FastAPI(title="Virtual Interview Patient")
app.add_middleware(
    CORSMiddleware,
    allow_origins=os.getenv("CORS_ORIGINS", "http://localhost:5173").split(","),
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(router)


@app.exception_handler(LLMError)
def llm_error(_: Request, e: LLMError) -> JSONResponse:
    return JSONResponse(status_code=502, content={"detail": str(e)})
