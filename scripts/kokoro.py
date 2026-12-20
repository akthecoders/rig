"""Private, idle-limited CPU worker. Stdin carries a fixed voice and token IDs."""
import io
import json
import signal
import struct
import sys
import wave

signal.alarm(35)
# Isolated Python (-I -S -B) excludes user packages, .pth hooks and cwd.
sys.path.append(sys.prefix + "/lib/python3.13/site-packages")
import numpy as np
import onnxruntime as ort

def load_session():
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    options.inter_op_num_threads = 1
    options.enable_cpu_mem_arena = False
    options.enable_mem_pattern = False
    options.log_severity_level = 3
    return ort.InferenceSession("model_quantized.onnx", sess_options=options, providers=["CPUExecutionProvider"])


def synthesize(session, voices, chunks):
    if not isinstance(chunks, list) or not 1 <= len(chunks) <= 24:
        raise ValueError()
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setparams((1, 2, 24000, 0, "NONE", "NONE"))
        for index, ids in enumerate(chunks):
            if not isinstance(ids, list) or not 1 <= len(ids) <= 360 or not all(type(i) == int and 1 <= i <= 177 for i in ids):
                raise ValueError()
            waveform = session.run(["waveform"], {
                "input_ids": np.array([[0, *ids, 0]], dtype=np.int64),
                "style": voices[len(ids) - 1:len(ids)],
                "speed": np.array([1.0], dtype=np.float32),
            })[0].reshape(-1)
            if not waveform.size or not np.isfinite(waveform).all():
                raise ValueError()
            if index:
                wav.writeframesraw(bytes(2400))
            wav.writeframesraw((np.clip(waveform, -1, 1) * 32767).astype("<i2").tobytes())
            if output.tell() > 8388608:
                raise ValueError()
    return output.getvalue()

def serve_one(session, styles):
    signal.alarm(60)
    line = sys.stdin.buffer.readline(65537)
    if not line:
        return False
    signal.alarm(35)
    if len(line) > 65536 or not line.endswith(b"\n"):
        raise ValueError()
    request = json.loads(line)
    wav = synthesize(session, styles[request["voice"]], request["chunks"])
    sys.stdout.buffer.write(struct.pack(">I", len(wav)))
    sys.stdout.buffer.write(wav)
    sys.stdout.buffer.flush()
    return True


if __name__ == "__main__":
    model = load_session()
    styles = {name: np.fromfile(name + ".bin", dtype="<f4").reshape(510, 256)
              for name in ("af_heart", "am_michael")}
    sys.stdout.buffer.write(struct.pack(">I", 0))
    sys.stdout.buffer.flush()
    while serve_one(model, styles):
        pass
