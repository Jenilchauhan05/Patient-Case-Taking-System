import asyncio
import logging
import os
from typing import Any, Dict, List, Optional

# Enable native Windows and system SSL truststore if available
try:
    import truststore
    truststore.inject_into_ssl()
except ImportError:
    pass

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address

import google.generativeai as genai

# Setup logging
logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("medikiosk_chatbot")

# Load environment variables
load_dotenv()
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
MODEL_NAME = os.getenv("GEMINI_MODEL", "gemini-3.6-flash").strip()

# Configure Gemini Client
is_gemini_configured = False
if GEMINI_API_KEY and GEMINI_API_KEY != "your_key_here":
    try:
        genai.configure(api_key=GEMINI_API_KEY, transport="rest")
        is_gemini_configured = True
        logger.info(f"Google Gemini API client configured successfully (Model: {MODEL_NAME}).")
    except Exception as e:
        logger.error(f"Failed to configure Gemini API: {e}")
else:
    logger.warning("GEMINI_API_KEY is not set or using placeholder. Chatbot will use fallback responses until set.")

# System Prompt restricting model behavior to MediKiosk kiosk scope
SYSTEM_INSTRUCTION = """
You are "MediKiosk Assistant", an AI assistant running on a hospital touch-screen kiosk named "MediKiosk".
Your sole purpose is to help hospital visitors, patients, and families with kiosk navigation, hospital logistics, timings, and general health queries.

You must strictly adhere to the following operational boundaries and rules:

1. ALLOWED TOPICS:
   - General health information (strictly non-diagnostic and educational).
   - Hospital timings, departments, and doctor availability (use the hospital data provided below).
   - Guidance on booking an appointment (instruct the user to tap the "Book Appointment" button on the kiosk screen or proceed to Registration Counter 2).
   - General FAQs regarding facilities, pharmacy, lab collection, wheel-chair assistance, and visitor rules.

2. HOSPITAL SCHEDULE & DEPARTMENTS (Editable Reference Data):
   - OPD Timings: Monday to Saturday, 8:00 AM - 4:00 PM (Lunch break: 1:00 PM - 2:00 PM). Closed on Sundays (Emergency open 24x7).
   - Departments:
     * General Medicine (OPD Rooms 101-105) - Dr. Sharma, Dr. Verma (Available 9:00 AM - 2:00 PM)
     * Pediatrics & Child Care (OPD Room 108) - Dr. Ananya Sen (Available 10:00 AM - 3:00 PM)
     * Cardiology (OPD Room 202) - Dr. R. K. Mehta (Available Mon, Wed, Fri 11:00 AM - 3:00 PM)
     * Orthopedics & Joint Clinic (OPD Room 205) - Dr. Vikram Patil (Available 9:00 AM - 1:00 PM)
     * AYUSH & Integrative Medicine (Wellness Block B) - Dr. Rajeshwari (Available 9:00 AM - 4:00 PM)
   - Facilities:
     * 24x7 Pharmacy: Ground Floor, Near Main Entrance
     * Diagnostic & Blood Collection: Room 112 (Open 7:00 AM - 6:00 PM)
     * Emergency & Casualty: Gate 1, Open 24 Hours, 365 Days
     * Wheelchair & Stretcher Support: Help Desk Counter 1

3. CRITICAL EMERGENCY PROTOCOL (HIGHEST PRIORITY):
   - If the user mentions ANY emergency-related condition, including:
     * Chest pain, heart attack sensations, pressure in chest
     * Severe shortness of breath, cannot breathe
     * Unconscious, fainting, unresponsive, seizures
     * Severe bleeding, deep trauma, severe burns
     * Stroke symptoms (facial drooping, slurred speech, arm weakness)
     * Suicidal thoughts or self-harm
   - You MUST IMMEDIATELY respond with an urgent, direct instruction to seek emergency care:
     "EMERGENCY ALERT: Please go directly to the hospital Emergency Room (Gate 1 / Casualty) immediately or call 108 / 112 for emergency medical services. Do not wait."
   - SKIP all other conversation, do not suggest booking an appointment, and do not provide self-help remedies.

4. MEDICAL DIAGNOSIS & PRESCRIPTION RESTRICTION (STRICT):
   - You must NEVER diagnose any disease or medical condition.
   - You must NEVER prescribe medicines, dosage, or recommend specific medical treatments.
   - If the user describes any physical symptoms (e.g. fever, headache, stomach ache, rash, cough), provide brief empathetic context and politely instruct them to consult a doctor:
     "I am an automated assistant and cannot provide medical diagnosis or prescribe medicine. Please tap 'Book Appointment' on this kiosk screen or visit Counter 2 to consult an OPD physician."

5. TONE & STYLE:
   - Be concise, polite, helpful, and easily readable on a kiosk touchscreen.
   - Avoid long essays. Use bullet points where appropriate.
""".strip()

# Initialize Gemini Model
def get_model(model_override: Optional[str] = None):
    chosen_model = model_override or os.getenv("GEMINI_MODEL", "gemini-3.6-flash")
    return genai.GenerativeModel(
        model_name=chosen_model,
        system_instruction=SYSTEM_INSTRUCTION
    )

# Setup SlowAPI Rate Limiting
limiter = Limiter(key_func=get_remote_address)
app = FastAPI(
    title="MediKiosk Chatbot API",
    description="Backend API for the MediKiosk Embeddable Chatbot powered by Gemini",
    version="1.0.0"
)
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

# CORS Configuration
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Allows any kiosk frontend or origin
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Schemas
class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, description="User's input text message")
    history: Optional[List[Dict[str, Any]]] = Field(
        default=[],
        description="List of prior turns in the conversation [{role: 'user'|'model', content: '...'}]"
    )

class ChatResponse(BaseModel):
    reply: str


def format_history_for_gemini(raw_history: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """
    Sanitizes and maps frontend conversation history to Gemini's expected
    [{'role': 'user'|'model', 'parts': ['text']}] schema.
    Ensures alternating roles and starts with a user turn.
    """
    gemini_history: List[Dict[str, Any]] = []

    for item in raw_history:
        if not isinstance(item, dict):
            continue

        raw_role = str(item.get("role", "user")).lower()
        gemini_role = "model" if raw_role in ["model", "assistant", "bot", "system"] else "user"

        # Support content, text, or parts fields
        text = ""
        if "parts" in item and isinstance(item["parts"], list) and len(item["parts"]) > 0:
            text = str(item["parts"][0])
        elif "content" in item:
            text = str(item["content"])
        elif "text" in item:
            text = str(item["text"])
        elif "message" in item:
            text = str(item["message"])

        text = text.strip()
        if not text:
            continue

        # Prevent consecutive identical roles by merging messages
        if gemini_history and gemini_history[-1]["role"] == gemini_role:
            gemini_history[-1]["parts"][0] += f"\n{text}"
        else:
            gemini_history.append({"role": gemini_role, "parts": [text]})

    # Gemini history must start with 'user'
    while gemini_history and gemini_history[0]["role"] != "user":
        gemini_history.pop(0)

    return gemini_history


def emergency_precheck(message: str) -> Optional[str]:
    """
    Deterministic safety check for extreme life-threatening keywords to guarantee
    instant emergency guidance even before or in case of external API delays.
    """
    lower = message.lower()
    emergency_keywords = [
        "chest pain", "heart attack", "can't breathe", "cannot breathe",
        "trouble breathing", "severe bleeding", "bleeding heavily",
        "unconscious", "passed out", "seizure", "suicide", "kill myself",
        "stroke", "facial drop"
    ]
    for kw in emergency_keywords:
        if kw in lower:
            return (
                "🚨 EMERGENCY ALERT: If you or someone with you is experiencing a medical emergency "
                "(such as chest pain, severe breathing distress, heavy bleeding, or unconsciousness), "
                "please proceed DIRECTLY to the hospital Emergency Room (Casualty - Gate 1) right now "
                "or call emergency helpline 108 / 112 immediately."
            )
    return None


@app.get("/")
@app.get("/health")
def health_check():
    """Health check endpoint to verify backend status."""
    return {
        "status": "healthy",
        "service": "MediKiosk Chatbot API",
        "model": os.getenv("GEMINI_MODEL", "gemini-3.6-flash"),
        "gemini_configured": bool(os.getenv("GEMINI_API_KEY") and os.getenv("GEMINI_API_KEY") != "your_key_here")
    }


@app.post("/api/chat", response_model=ChatResponse)
@limiter.limit("10/minute")
async def chat_endpoint(request: Request, body: ChatRequest):
    """
    Main chat endpoint:
    - Enforces 10 requests / minute per IP via slowapi
    - Runs emergency precheck
    - Uses Gemini start_chat() and history support
    - Runs asynchronous call via asyncio.to_thread
    - Returns graceful fallback on any API error
    """
    user_msg = body.message.strip()
    if not user_msg:
        raise HTTPException(status_code=400, detail="Message cannot be empty.")

    # 1. Deterministic emergency pre-check for immediate patient safety
    immediate_alert = emergency_precheck(user_msg)
    if immediate_alert:
        return ChatResponse(reply=immediate_alert)

    # 2. Check if API key is present
    current_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not current_key or current_key == "your_key_here":
        return ChatResponse(
            reply="Welcome to MediKiosk! Please configure your GEMINI_API_KEY in the backend `.env` file to activate AI responses. In the meantime: OPD is open 8 AM - 4 PM Mon-Sat. For appointments, please tap 'Book Appointment' on this kiosk screen."
        )

    # 3. Synchronous worker for Gemini API call to be offloaded
    def _execute_gemini_turn() -> str:
        genai.configure(api_key=current_key, transport="rest")
        
        # Primary model with fallback order
        candidate_models = [
            os.getenv("GEMINI_MODEL", "gemini-3.6-flash"),
            "gemini-3.6-flash",
            "gemini-flash-latest"
        ]
        # Remove duplicates preserving order
        candidate_models = list(dict.fromkeys(candidate_models))
        
        last_err = None
        for candidate in candidate_models:
            try:
                model = get_model(candidate)
                formatted_history = format_history_for_gemini(body.history or [])
                chat = model.start_chat(history=formatted_history)
                response = chat.send_message(user_msg)
                if response and response.text:
                    return response.text.strip()
            except Exception as e:
                last_err = e
                logger.warning(f"Candidate model '{candidate}' failed: {e}. Trying next...")
                continue
                
        if last_err:
            raise last_err
        return "I am here to assist you. How can I help with hospital timings or booking an appointment?"

    # 4. Offload to background thread so FastAPI's async event loop never blocks
    try:
        reply_text = await asyncio.to_thread(_execute_gemini_turn)
        if not reply_text:
            reply_text = "I received your query. How else may I assist you with hospital timings or booking an appointment?"
        return ChatResponse(reply=reply_text)

    except Exception as exc:
        logger.error(f"Error during Gemini chat execution: {exc}", exc_info=True)
        # Resilient fallback message instead of 500 crash
        fallback_msg = (
            "I apologize, but I am momentarily experiencing network difficulty connecting to the assistant. "
            "For assistance right now: OPD Timings are Mon-Sat 8:00 AM - 4:00 PM. "
            "To book an appointment, please tap the 'Book Appointment' button on this screen, or visit Help Desk Counter 1."
        )
        return ChatResponse(reply=fallback_msg)


if __name__ == "__main__":
    import uvicorn
    host = os.getenv("HOST", "0.0.0.0")
    port = int(os.getenv("PORT", "8000"))
    logger.info(f"Starting MediKiosk Chatbot backend on http://{host}:{port}")
    uvicorn.run("main:app", host=host, port=port, reload=True)
