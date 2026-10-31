"""Muon speech service. Deploy with `python -m modal deploy modal_service/tts_service.py`."""
import modal

app = modal.App("muon-tts")
cache = modal.Volume.from_name("muon-tts-model-cache", create_if_missing=True)
common = {"HF_HOME": "/cache/huggingface", "HF_HUB_ENABLE_HF_TRANSFER": "0"}
meta_image = (modal.Image.debian_slim(python_version="3.11")
    .pip_install("torch==2.6.0", "transformers==4.48.3", "sentencepiece", "accelerate", "soundfile", "huggingface_hub[hf_xet]")
    .env(common))
chatter_image = (modal.Image.debian_slim(python_version="3.11")
    .apt_install("libsndfile1")
    .pip_install("chatterbox-tts==0.1.6", "soundfile", "huggingface_hub[hf_xet]")
    .env(common))
web_image = modal.Image.debian_slim(python_version="3.11").pip_install("fastapi[standard]")

@app.cls(image=meta_image, gpu="A10G", volumes={"/cache": cache}, timeout=600, scaledown_window=60)
class Seamless:
    @modal.enter()
    def load(self):
        import torch
        from transformers import AutoProcessor, SeamlessM4Tv2Model
        model_id = "facebook/seamless-m4t-v2-large"
        self.processor = AutoProcessor.from_pretrained(model_id)
        self.model = SeamlessM4Tv2Model.from_pretrained(model_id, torch_dtype=torch.float16).to("cuda").eval()
        cache.commit()

    @modal.method()
    def generate(self, text):
        import io, soundfile as sf, torch
        inputs = self.processor(text=text, src_lang="eng", return_tensors="pt").to("cuda")
        with torch.inference_mode():
            audio = self.model.generate(**inputs, tgt_lang="eng")[0].cpu().float().numpy().squeeze()
        out = io.BytesIO(); sf.write(out, audio, 16000, format="WAV"); return out.getvalue()

@app.cls(image=chatter_image, gpu="A10G", volumes={"/cache": cache}, timeout=600, scaledown_window=60)
class Chatterbox:
    @modal.enter()
    def load(self):
        from chatterbox.tts import ChatterboxTTS
        self.model = ChatterboxTTS.from_pretrained(device="cuda")
        cache.commit()

    @modal.method()
    def generate(self, text):
        import io, soundfile as sf, torch
        with torch.inference_mode(): audio = self.model.generate(text).cpu().float().numpy().squeeze()
        out = io.BytesIO(); sf.write(out, audio, self.model.sr, format="WAV"); return out.getvalue()

@app.function(image=web_image, secrets=[modal.Secret.from_name("muon-tts-auth")], timeout=600)
@modal.asgi_app()
def web():
    import os, secrets
    from fastapi import FastAPI, Header, HTTPException
    from fastapi.responses import Response
    from pydantic import BaseModel, Field
    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    class Request(BaseModel):
        model: str
        input: str = Field(min_length=1, max_length=2000)
        voice: str
        response_format: str = "wav"
    @api.post("/v1/audio/speech")
    async def speech(request: Request, authorization: str = Header(default="")):
        expected = os.environ["MUON_TTS_API_KEY"]
        if not secrets.compare_digest(authorization, "Bearer " + expected):
            raise HTTPException(status_code=401, detail="Unauthorized")
        if request.voice != "default" or request.response_format != "wav":
            raise HTTPException(status_code=400, detail="Only default voice and WAV format are supported")
        if request.model == "facebook/seamless-m4t-v2-large":
            wav = await Seamless().generate.remote.aio(request.input)
        elif request.model == "ResembleAI/chatterbox":
            wav = await Chatterbox().generate.remote.aio(request.input)
        else:
            raise HTTPException(status_code=400, detail="Unknown model")
        return Response(content=wav, media_type="audio/wav")
    return api
