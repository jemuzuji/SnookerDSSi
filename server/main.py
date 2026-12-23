"""
SnookerDSSi — AR Visual Anchor Server (Cloud Anchors-style 6DoF Localization)
Runs on Windows (AMD RX 580 8GB / CPU) or macOS/Linux.

Endpoints:
  GET  /health           -> Server status & engine info
  POST /anchor/register  -> Host uploads room reference frame + table pose
  POST /anchor/localize  -> Guest uploads camera frame -> returns relative 3D pose
"""

import base64
import math
import time
from typing import Any, Dict, List, Optional

import cv2
import numpy as np
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

# Check if DirectML (AMD RX 580 / Windows GPU via DirectX 12) is installed
DIRECTML_AVAILABLE = False
try:
    import onnxruntime as ort
    if "DmlExecutionProvider" in ort.get_available_providers():
        DIRECTML_AVAILABLE = True
except Exception:
    pass

app = FastAPI(title="SnookerDSSi AR Visual Anchor Server", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# In-memory room anchor store (auto-pruned after 2 hours)
ROOM_ANCHORS: Dict[str, Dict[str, Any]] = {}
ANCHOR_TTL_SECONDS = 7200

# High-accuracy SIFT extractor (built into OpenCV 4.4+, fast on Windows CPU)
SIFT = cv2.SIFT_create(nfeatures=1400, contrastThreshold=0.03, edgeThreshold=12)


class CameraPose(BaseModel):
    x: float = 0.0
    y: float = 1.5
    z: float = 2.3
    qx: float = 0.0
    qy: float = 0.0
    qz: float = 0.0
    qw: float = 1.0


class RegisterRequest(BaseModel):
    room_code: str
    image_b64: str
    fov_deg: float = 54.0
    table_pose: Dict[str, Any] = {}
    camera_pose: CameraPose = CameraPose()


class LocalizeRequest(BaseModel):
    room_code: str
    image_b64: str
    fov_deg: float = 54.0
    camera_pose: CameraPose = CameraPose()


def _prune_old_rooms() -> None:
    now = time.time()
    expired = [k for k, v in list(ROOM_ANCHORS.items()) if now - v["created_at"] > ANCHOR_TTL_SECONDS]
    for k in expired:
        ROOM_ANCHORS.pop(k, None)


def _decode_b64_gray(image_b64: str, max_dim: int = 720) -> np.ndarray:
    if "," in image_b64:
        image_b64 = image_b64.split(",", 1)[1]
    raw = base64.b64decode(image_b64)
    arr = np.frombuffer(raw, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_GRAYSCALE)
    if img is None:
        raise ValueError("Invalid image payload")
    h, w = img.shape[:2]
    scale = min(1.0, max_dim / float(max(h, w)))
    if scale < 1.0:
        img = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    # Mild CLAHE improves indoor matching under dim or uneven lighting
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    return clahe.apply(img)


def _build_camera_matrix(width: int, height: int, fov_deg: float) -> np.ndarray:
    fov_rad = math.radians(max(25.0, min(110.0, fov_deg)))
    fy = (height / 2.0) / math.tan(fov_rad / 2.0)
    fx = fy
    cx = width / 2.0
    cy = height / 2.0
    return np.array([[fx, 0.0, cx], [0.0, fy, cy], [0.0, 0.0, 1.0]], dtype=np.float64)


def _rotation_matrix_to_yaw(R: np.ndarray) -> float:
    """Extracts horizontal yaw angle (radians around Y axis) from a 3x3 OpenCV rotation matrix."""
    return float(math.atan2(R[0, 2], R[2, 2]))


@app.get("/health")
def health() -> Dict[str, Any]:
    _prune_old_rooms()
    return {
        "ok": True,
        "service": "SnookerDSSi AR Visual Anchor Server",
        "active_rooms": len(ROOM_ANCHORS),
        "directml_gpu": DIRECTML_AVAILABLE,
        "engine": "OpenCV SIFT + RANSAC Essential Matrix" + (" (DirectML Ready)" if DIRECTML_AVAILABLE else ""),
    }


@app.post("/anchor/register")
def register_anchor(req: RegisterRequest) -> Dict[str, Any]:
    _prune_old_rooms()
    code = req.room_code.strip().upper()
    if not code:
        raise HTTPException(status_code=400, detail="room_code is required")

    try:
        gray = _decode_b64_gray(req.image_b64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Cannot decode image: {exc}")

    t0 = time.perf_counter()
    keypoints, descriptors = SIFT.detectAndCompute(gray, None)
    if descriptors is None or len(keypoints) < 25:
        return {
            "ok": False,
            "message": "ภาพห้องมีจุดเด่นน้อยเกินไป (พื้นเรียบหรือมืดเกินไป) ลองหันให้เห็นเฟอร์นิเจอร์/ขอบพื้นแล้วกดใหม่",
            "keypoints_count": 0 if keypoints is None else len(keypoints),
        }

    pts = np.array([kp.pt for kp in keypoints], dtype=np.float32)
    h, w = gray.shape[:2]

    ROOM_ANCHORS[code] = {
        "created_at": time.time(),
        "pts": pts,
        "descriptors": descriptors,
        "width": w,
        "height": h,
        "fov_deg": req.fov_deg,
        "table_pose": req.table_pose,
        "camera_pose": req.camera_pose.model_dump(),
    }

    elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
    return {
        "ok": True,
        "room_code": code,
        "keypoints_count": len(keypoints),
        "elapsed_ms": elapsed_ms,
        "engine": "OpenCV SIFT + RANSAC",
    }


@app.post("/anchor/localize")
def localize_guest(req: LocalizeRequest) -> Dict[str, Any]:
    _prune_old_rooms()
    code = req.room_code.strip().upper()
    anchor = ROOM_ANCHORS.get(code)
    if not anchor:
        return {
            "ok": False,
            "matched": False,
            "message": f"ยังไม่พบข้อมูลห้อง {code} บน AR Server (ให้หัวห้องกดบันทึกจุด AR Server ก่อน)",
        }

    try:
        gray = _decode_b64_gray(req.image_b64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Cannot decode image: {exc}")

    t0 = time.perf_counter()
    kps_g, desc_g = SIFT.detectAndCompute(gray, None)
    if desc_g is None or len(kps_g) < 20:
        return {
            "ok": True,
            "matched": False,
            "inliers": 0,
            "message": "กล้องเครื่องนี้จับจุดเด่นได้น้อย ลองส่องไปบริเวณเดียวกับที่หัวห้องสแกนแล้วกดซิงก์ใหม่",
        }

    # FLANN KD-Tree matcher for fast SIFT matching
    index_params = dict(algorithm=1, trees=5)
    search_params = dict(checks=50)
    flann = cv2.FlannBasedMatcher(index_params, search_params)
    raw_matches = flann.knnMatch(anchor["descriptors"], desc_g, k=2)

    good_matches = []
    for pair in raw_matches:
        if len(pair) == 2:
            m, n = pair
            if m.distance < 0.72 * n.distance:
                good_matches.append(m)

    if len(good_matches) < 14:
        return {
            "ok": True,
            "matched": False,
            "inliers": 0,
            "total_matches": len(good_matches),
            "message": f"จับคู่ภาพห้องได้น้อย ({len(good_matches)} จุด) ลองหันกล้องไปมองมุมเดียวกับหัวห้องแล้วกดซิงก์อีกครั้ง",
        }

    pts_host = np.array([anchor["pts"][m.queryIdx] for m in good_matches], dtype=np.float64)
    pts_guest = np.array([kps_g[m.trainIdx].pt for m in good_matches], dtype=np.float64)

    h_g, w_g = gray.shape[:2]
    K_host = _build_camera_matrix(anchor["width"], anchor["height"], anchor.get("fov_deg", 54.0))
    K_guest = _build_camera_matrix(w_g, h_g, req.fov_deg)

    # Normalize each device's keypoints with its OWN camera intrinsics so mixed devices
    # (e.g. iPhone Portrait + iPad Landscape) match with exact epipolar geometry
    pts_host_norm = cv2.undistortPoints(pts_host.reshape(-1, 1, 2), K_host, None).reshape(-1, 2)
    pts_guest_norm = cv2.undistortPoints(pts_guest.reshape(-1, 1, 2), K_guest, None).reshape(-1, 2)
    K_eye = np.eye(3, dtype=np.float64)
    norm_thresh = 1.5 / max(K_host[0, 0], K_guest[0, 0])

    # Estimate relative 6DoF camera pose via RANSAC Essential Matrix
    E, mask_e = cv2.findEssentialMat(
        pts_host_norm, pts_guest_norm, K_eye, method=cv2.RANSAC, prob=0.999, threshold=norm_thresh
    )

    if E is None or mask_e is None:
        return {
            "ok": True,
            "matched": False,
            "inliers": 0,
            "total_matches": len(good_matches),
            "message": "คำนวณมุมกล้องไม่ได้ ลองขยับมุมเล็กน้อยแล้วส่องไปบริเวณเดียวกันอีกครั้ง",
        }

    inlier_count, R, t, mask_pose = cv2.recoverPose(E, pts_host_norm, pts_guest_norm, K_eye, mask=mask_e)
    inlier_count = int(inlier_count)

    if inlier_count < 12:
        return {
            "ok": True,
            "matched": False,
            "inliers": inlier_count,
            "total_matches": len(good_matches),
            "message": f"ความแม่นยำยังไม่พอ ({inlier_count} inliers) ลองส่องพื้นที่เดียวกับหัวห้องให้ชัดขึ้นแล้วกดซิงก์ใหม่",
        }

    # Exact Guest/Live camera yaw & position expressed in Host's camera coordinate frame:
    # OpenCV pose: x_cur = R * x_host + t  =>  camera center in Host frame is C = -R^T * t
    # Host forward (+Z_cv) maps to Three.js (-Z_world); Host right (+X_cv) maps to Three.js (+X_world)
    delta_yaw_rad = float(math.atan2(-R[2, 0], R[2, 2]))

    # Estimate metric scale from host table distance (meters)
    host_dist = float(anchor["table_pose"].get("distance", 2.3))
    pixel_shift = float(np.median(np.linalg.norm(pts_guest - pts_host, axis=1)))
    norm_shift = pixel_shift / float(max(w_g, h_g))
    est_baseline = min(2.4, max(0.0, norm_shift * host_dist * 1.35))

    cam_in_host = -(R.T @ t).reshape(3)
    tx = float(cam_in_host[0]) * est_baseline
    ty = 0.0  # Keep snooker table locked flat on the floor plane
    tz = float(cam_in_host[2]) * est_baseline

    confidence = min(0.99, round(inlier_count / max(24.0, float(len(good_matches))), 2))
    elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)

    return {
        "ok": True,
        "matched": True,
        "confidence": confidence,
        "inliers": inlier_count,
        "total_matches": len(good_matches),
        "delta_yaw_rad": round(delta_yaw_rad, 5),
        "relative_translation": [round(tx, 3), ty, round(tz, 3)],
        "host_anchor": anchor["table_pose"],
        "elapsed_ms": elapsed_ms,
        "engine": "OpenCV SIFT + RANSAC Essential Matrix",
    }
