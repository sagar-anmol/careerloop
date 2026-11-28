"use client";

import React, { useState, useRef, useEffect } from "react";
import Dialog from "@mui/material/Dialog";
import DialogTitle from "@mui/material/DialogTitle";
import DialogContent from "@mui/material/DialogContent";
import DialogActions from "@mui/material/DialogActions";
import Stepper from "@mui/material/Stepper";
import Step from "@mui/material/Step";
import StepLabel from "@mui/material/StepLabel";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import Button from "@mui/material/Button";
import TextField from "@mui/material/TextField";
import MenuItem from "@mui/material/MenuItem";
import Alert from "@mui/material/Alert";
import Chip from "@mui/material/Chip";
import Paper from "@mui/material/Paper";
import IconButton from "@mui/material/IconButton";
import CircularProgress from "@mui/material/CircularProgress";
import CloseIcon from "@mui/icons-material/Close";
import PhotoCameraIcon from "@mui/icons-material/PhotoCamera";
import UploadFileIcon from "@mui/icons-material/UploadFile";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import VideocamIcon from "@mui/icons-material/Videocam";
import RefreshIcon from "@mui/icons-material/Refresh";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import WarningAmberIcon from "@mui/icons-material/WarningAmber";
import LockIcon from "@mui/icons-material/Lock";
import { startPayuCheckout, normalizePhone, CandidateRegistrationInput } from "@/lib/candidateService";
import { detectFaces, FaceDetectionResult } from "@/lib/faceDetectionService";

export interface CandidateOnboardingData extends Partial<CandidateRegistrationInput> {
  fullName: string;
  email: string;
  phone: string;
  domain: string;
  experience: string;
  city: string;
  candidateId: string;
  photo?: string | null;
  resumeName?: string;
  [key: string]: unknown;
}

interface MuiOnboardingModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Pre-selects the plan (e.g. when the user clicked a pricing card). */
  initialPlan?: "starter_practice" | "pro_all_access" | "mentorship_1on1";
}

const steps = ["Candidate Info", "Live Photo ID", "Program & Consent", "Payment"];

type PlanKey = "starter_practice" | "pro_all_access" | "mentorship_1on1";

const PLAN_META: Record<PlanKey, { price: string; amountInr: number; name: string }> = {
  starter_practice: { price: "₹999", amountInr: 999, name: "Starter Practice Pass" },
  pro_all_access: { price: "₹4,999", amountInr: 4999, name: "Pro All-Access" },
  mentorship_1on1: { price: "₹8,999", amountInr: 8999, name: "1-on-1 Intensive" },
};

export function MuiOnboardingModal({
  isOpen,
  onClose,
  initialPlan = "pro_all_access",
}: MuiOnboardingModalProps) {
  const [activeStep, setActiveStep] = useState(0);

  // Form State
  const [formData, setFormData] = useState({
    fullName: "",
    email: "",
    password: "",
    phone: "",
    domain: "",
    experience: "",
    city: "",
  });

  const [formErrors, setFormErrors] = useState<Record<string, string>>({});

  // Camera State
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [capturedPhoto, setCapturedPhoto] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [faceResult, setFaceResult] = useState<FaceDetectionResult | null>(null);
  // Grace window: one flaky frame from the detector (a blink, a head turn, a
  // dim frame) must not disable the capture button mid-onboarding.
  const lastGoodFaceAtRef = useRef(0);
  const faceGraceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [faceGraceActive, setFaceGraceActive] = useState(false);

  // Program & Consent State
  const [selectedPlan, setSelectedPlan] = useState<PlanKey>(initialPlan);
  const [consentAgreed, setConsentAgreed] = useState(false);
  const [step2Submitted, setStep2Submitted] = useState(false);

  // Payment state — the actual checkout hand-off happens via a server-created
  // PayU order; nothing money-related is computed or stored in the browser.

  // Resume State
  const [resumeFile, setResumeFile] = useState<File | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [checkingAvailability, setCheckingAvailability] = useState(false);

  // Email verification (human check): a 6-digit code is mailed the moment the
  // candidate completes the email field. Step 0 cannot continue until the code
  // is verified; registration consumes the verification server-side.
  const [otpStatus, setOtpStatus] = useState<"idle" | "sending" | "sent" | "verifying" | "verified" | "error">("idle");
  const [otpCode, setOtpCode] = useState("");
  const [otpError, setOtpError] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);
  const [verifiedEmail, setVerifiedEmail] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);

  // Start/Stop Camera when entering or leaving Step 1
  useEffect(() => {
    let activeStream: MediaStream | null = null;

    if (isOpen && activeStep === 1 && !capturedPhoto) {
      if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        navigator.mediaDevices
          .getUserMedia({ video: { width: 640, height: 480 } })
          .then((mediaStream) => {
            activeStream = mediaStream;
            setCameraError(null);
            setStream(mediaStream);
            if (videoRef.current) {
              videoRef.current.srcObject = mediaStream;
              videoRef.current.play().catch((e) => console.debug("Video play err:", e));
            }
          })
          .catch((err: unknown) => {
            console.warn("Camera access error:", err);
            setCameraError(
              "Camera permission was denied or no camera device found. You may use a simulated verification snapshot for testing."
            );
          });
      } else {
        setTimeout(() => {
          setCameraError("Webcam access not supported in this browser environment.");
        }, 0);
      }
    }

    return () => {
      if (activeStream) {
        activeStream.getTracks().forEach((track) => track.stop());
      }
      setStream((prev) => {
        if (prev) {
          prev.getTracks().forEach((track) => track.stop());
        }
        return null;
      });
      setFaceResult(null);
    };
  }, [isOpen, activeStep, capturedPhoto]);

  // Real-time Face Tracking during Onboarding Photo verification
  useEffect(() => {
    if (!isOpen || activeStep !== 1 || !stream || capturedPhoto) {
      return;
    }

    const interval = setInterval(async () => {
      if (videoRef.current) {
        try {
          const res = await detectFaces(videoRef.current);
          setFaceResult(res);
          // A verified or merely off-centre face still proves a person is
          // there, so both extend the grace window.
          if (res.status === "verified" || res.status === "misaligned") {
            lastGoodFaceAtRef.current = Date.now();
            setFaceGraceActive(true);
            if (faceGraceTimerRef.current) clearTimeout(faceGraceTimerRef.current);
            faceGraceTimerRef.current = setTimeout(() => setFaceGraceActive(false), 3000);
          }
        } catch (e) {
          console.debug("Onboarding face tracking error:", e);
        }
      }
    }, 600);

    return () => {
      clearInterval(interval);
      if (faceGraceTimerRef.current) clearTimeout(faceGraceTimerRef.current);
      setFaceGraceActive(false);
    };
  }, [isOpen, activeStep, stream, capturedPhoto]);

  const stopCamera = () => {
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      setStream(null);
    }
  };

  const startCamera = async () => {
    setCameraError(null);
    try {
      if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        const mediaStream = await navigator.mediaDevices.getUserMedia({
          video: { width: 640, height: 480 },
        });
        setStream(mediaStream);
        if (videoRef.current) {
          videoRef.current.srcObject = mediaStream;
          videoRef.current.play().catch((e) => console.debug("Video play err:", e));
        }
      }
    } catch (err: unknown) {
      console.warn("Camera restart error:", err);
    }
  };

  const capturePhoto = async () => {
    if (videoRef.current && canvasRef.current) {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      canvas.width = video.videoWidth || 640;
      canvas.height = video.videoHeight || 480;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        // Run face detection on the captured canvas frame before accepting
        const detectRes = await detectFaces(canvas);
        setFaceResult(detectRes);

        const withinGrace = Date.now() - lastGoodFaceAtRef.current < 3000;

        // Only hard-block conditions stop capture. A momentary "no_face" or an
        // off-centre face is accepted while the 3 s grace window is open.
        if (detectRes.status === "multiple_faces") {
          setCameraError("Cannot capture: Multiple persons detected. Only one candidate is allowed in the verified photo ID.");
          return;
        }

        if (detectRes.status === "camera_blocked") {
          setCameraError("Cannot capture: The camera appears covered or the room is too dark. Improve lighting and try again.");
          return;
        }

        if (detectRes.status === "no_face" && !withinGrace) {
          setCameraError("Cannot capture: No face detected. Please position your face directly in front of the camera.");
          return;
        }

        const dataUrl = canvas.toDataURL("image/jpeg");
        setCapturedPhoto(dataUrl);
        setCameraError(null);
        stopCamera();
      }
    }
  };

  const retakePhoto = () => {
    setCapturedPhoto(null);
    lastGoodFaceAtRef.current = 0;
    if (faceGraceTimerRef.current) clearTimeout(faceGraceTimerRef.current);
    setFaceGraceActive(false);
    startCamera();
  };

  // --- Email verification (OTP) ---
  // Countdown for the resend button.
  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setInterval(() => setResendIn((s) => (s > 0 ? s - 1 : 0)), 1000);
    return () => clearInterval(t);
  }, [resendIn]);

  const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  const handleSendOtp = async (emailArg?: string) => {
    const email = (emailArg ?? formData.email).trim();
    if (!EMAIL_PATTERN.test(email)) return;
    setOtpStatus("sending");
    setOtpError(null);
    try {
      const res = await fetch("/api/auth/send-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; retryAfterSeconds?: number };
      if (!res.ok) {
        setOtpStatus("error");
        setOtpError(json.error || "Could not send the verification code.");
        if (typeof json.retryAfterSeconds === "number") setResendIn(json.retryAfterSeconds);
        return;
      }
      setOtpStatus("sent");
      setOtpCode("");
      setResendIn(60);
    } catch {
      setOtpStatus("error");
      setOtpError("Network problem — please try again.");
    }
  };

  // Fires when the email field loses focus with a valid address: check for
  // duplicates first, then mail the code.
  const handleEmailBlur = async () => {
    const email = formData.email.trim();
    if (!EMAIL_PATTERN.test(email)) return;
    if (email === verifiedEmail && otpStatus === "verified") return;
    try {
      const res = await fetch("/api/auth/check-availability", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const json = (await res.json().catch(() => ({}))) as { emailTaken?: boolean };
      if (json?.emailTaken) {
        setFormErrors({ email: "An account with this email already exists. Sign in instead." });
        return;
      }
    } catch {
      /* availability check unreachable — go ahead with the code anyway */
    }
    await handleSendOtp(email);
  };

  const handleVerifyOtp = async (codeArg?: string) => {
    const code = (codeArg ?? otpCode).replace(/\D/g, "");
    if (code.length !== 6) return;
    setOtpStatus("verifying");
    setOtpError(null);
    try {
      const res = await fetch("/api/auth/verify-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: formData.email.trim(), otp: code }),
      });
      const json = (await res.json().catch(() => ({}))) as { success?: boolean; error?: string };
      if (res.ok && json.success) {
        setOtpStatus("verified");
        setVerifiedEmail(formData.email.trim());
        return;
      }
      setOtpStatus("sent");
      setOtpError(json.error || "Incorrect code.");
    } catch {
      setOtpStatus("sent");
      setOtpError("Network problem — please try again.");
    }
  };

  const handleOtpChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const digits = e.target.value.replace(/\D/g, "").slice(0, 6);
    setOtpCode(digits);
    setOtpError(null);
    if (digits.length === 6) void handleVerifyOtp(digits);
  };

  // Editing the email invalidates any prior verification.
  const handleEmailChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setFormData({ ...formData, email: value });
    if (otpStatus === "verified" && value.trim() !== verifiedEmail) {
      setOtpStatus("idle");
      setVerifiedEmail("");
      setOtpCode("");
    }
    if (saveError) setSaveError(null);
  };

  // Step 1 validation. Field checks first; then a server availability check
  // so a duplicate email/phone errors out HERE — before the candidate wastes
  // time on the photo and payment steps. (register re-verifies authoritatively.)
  const handleValidateStep0 = async () => {
    const errors: Record<string, string> = {};
    if (!formData.fullName.trim()) errors.fullName = "Full name is required (as per matriculation marksheet)";
    if (!formData.email.trim() || !formData.email.includes("@"))
      errors.email = "Valid email address is required";
    if (!formData.password || formData.password.length < 6)
      errors.password = "Password must be at least 6 characters";
    if (!/^\d{10}$/.test(formData.phone))
      errors.phone = "Enter a valid 10-digit mobile number";
    if (!formData.city.trim()) errors.city = "Current city/location is required";
    if (!formData.domain.trim()) errors.domain = "Educational qualification is required";
    if (!formData.experience.trim()) errors.experience = "Passing / experience status is required";

    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      return;
    }
    setFormErrors({});

    // Human check: the email must carry a verified OTP before the photo step.
    if (otpStatus !== "verified" || formData.email.trim() !== verifiedEmail) {
      setFormErrors({ email: "Verify your email with the 6-digit code we sent before continuing." });
      if (otpStatus === "idle" || otpStatus === "error") void handleSendOtp();
      return;
    }

    setCheckingAvailability(true);
    try {
      const res = await fetch("/api/auth/check-availability", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: formData.email.trim(), phone: formData.phone }),
      });
      const json = (await res.json().catch(() => null)) as
        | { emailTaken?: boolean; phoneTaken?: boolean }
        | null;
      if (json?.emailTaken) {
        setFormErrors({
          email: "An account with this email already exists. Sign in instead.",
        });
        return;
      }
      if (json?.phoneTaken) {
        setFormErrors({
          phone: "This mobile number is already registered with another account.",
        });
        return;
      }
      setActiveStep(1);
    } catch {
      // Pre-check unreachable — let the candidate continue; the final
      // registration still refuses duplicates.
      setActiveStep(1);
    } finally {
      setCheckingAvailability(false);
    }
  };

  // Step 2 validation
  const handleValidateStep1 = () => {
    if (!capturedPhoto) {
      setCameraError("Live photo ID verification is compulsory before proceeding.");
      return;
    }
    setActiveStep(2);
  };

  // Step 3 gate (Program & Consent): require resume + consent, then advance to Payment.
  const handleValidateStep2 = () => {
    setStep2Submitted(true);
    if (!resumeFile) {
      setSaveError("Uploading your resume (PDF/DOCX) is compulsory to proceed.");
      return;
    }
    if (!consentAgreed) {
      setSaveError("You must accept the DPDP data processing & terms consent to proceed.");
      return;
    }
    setSaveError(null);
    setActiveStep(3);
  };



  // Step 3 (Secure Payment): account creation is gated on payment. The server
  // validates plan + dossier + OTP, stores the payload against a unique txnid
  // and hands the browser to PayU. The account is created only when PayU's
  // verified callback reaches /api/payment/callback — never before.
  const handlePayWithPayu = async () => {
    const newId = `CL-2026-${Math.floor(100000 + Math.random() * 900000)}`;
    setIsSaving(true);
    setSaveError(null);
    try {
      await startPayuCheckout({
        fullName: formData.fullName,
        email: formData.email,
        password: formData.password,
        phone: formData.phone,
        domain: formData.domain,
        experience: formData.experience,
        city: formData.city,
        candidateId: newId,
        photoBase64: capturedPhoto,
        resumeFile,
        selectedPlan,
      });
      // The page has navigated to PayU's hosted checkout — nothing else to do.
    } catch (err: unknown) {
      console.error("Could not start PayU checkout:", err);
      const msg = err instanceof Error ? err.message : "Could not start payment. Please try again.";
      setSaveError(msg);
      setIsSaving(false);
    }
  };

  const handleClose = () => {
    stopCamera();
    onClose();
  };

  // Capture gating. Anything except a hard block is allowed to capture:
  //  - multiple_faces / camera_blocked are genuine problems
  //  - no_face is allowed while the 3 s grace window from the last good reading
  //    is still open (the live loop re-reads every 600 ms)
  //  - misaligned is a hint, not a blocker
  const faceHardBlocked =
    faceResult?.status === "multiple_faces" || faceResult?.status === "camera_blocked";
  const canCapture =
    Boolean(faceResult) && !faceHardBlocked && (faceResult?.status !== "no_face" || faceGraceActive);

  return (
    <Dialog
      open={isOpen}
      onClose={handleClose}
      maxWidth="sm"
      fullWidth
      slotProps={{
        paper: {
          sx: {
            bgcolor: "background.paper",
            borderRadius: 3,
            p: 1,
          },
        },
      }}
    >
      {/* Dialog Header */}
      <DialogTitle sx={{ m: 0, p: 2.5, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <Box>
          <Typography variant="h6" sx={{ fontWeight: 700 }}>
            Candidate Onboarding
          </Typography>
          <Typography variant="caption" sx={{ color: "text.secondary" }}>
            Step {activeStep + 1} of 4 • CareerLoop Enrollment
          </Typography>
        </Box>
        <IconButton aria-label="close" onClick={handleClose} size="small">
          <CloseIcon />
        </IconButton>
      </DialogTitle>

      {/* Stepper Indicator */}
      <Box sx={{ px: 3, pb: 2 }}>
        <Stepper activeStep={activeStep} alternativeLabel>
          {steps.map((label) => (
            <Step key={label}>
              <StepLabel
                slotProps={{
                  stepIcon: {
                    sx: {
                      "&.Mui-active": { color: "primary.main" },
                      "&.Mui-completed": { color: "#10b981" },
                    },
                  },
                }}
              >
                <Typography variant="caption" sx={{ fontWeight: 600 }}>
                  {label}
                </Typography>
              </StepLabel>
            </Step>
          ))}
        </Stepper>
      </Box>

      {/* Dialog Content */}
      <DialogContent sx={{ px: 3, py: 2 }}>
        {/* STEP 0: CANDIDATE INFO */}
        {activeStep === 0 && (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <Alert severity="info" variant="outlined" sx={{ mb: 1, py: 0.5 }}>
              Please ensure that your information here matches exactly with your matriculation (10th) marksheet.
            </Alert>

            <TextField
              label="Full Name"
              size="small"
              fullWidth
              value={formData.fullName}
              onChange={(e) => setFormData({ ...formData, fullName: e.target.value })}
              error={Boolean(formErrors.fullName)}
              helperText={formErrors.fullName}
              placeholder="e.g. Rahul Sharma"
              required
            />

            <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 2 }}>
              <TextField
                label="Email Address"
                size="small"
                fullWidth
                type="email"
                value={formData.email}
                onChange={handleEmailChange}
                onBlur={handleEmailBlur}
                error={Boolean(formErrors.email)}
                helperText={
                  formErrors.email ||
                  (otpStatus === "verified" ? "Email verified." : "We'll send a 6-digit code here as soon as you complete this field.")
                }
                placeholder="rahul@example.com"
                required
              />
              <TextField
                label="Password"
                size="small"
                fullWidth
                type="password"
                value={formData.password}
                onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                error={Boolean(formErrors.password)}
                helperText={formErrors.password || "Minimum 6 characters"}
                placeholder="Create secure password"
                required
              />
            </Box>

            {/* Email verification (OTP) — appears once the email field is completed */}
            {EMAIL_PATTERN.test(formData.email.trim()) && otpStatus !== "verified" && (
              <Box
                sx={{
                  border: "1px solid",
                  borderColor: otpError ? "error.main" : "divider",
                  bgcolor: "rgba(37, 99, 235, 0.04)",
                  borderRadius: 2,
                  p: 1.5,
                  display: "flex",
                  flexDirection: "column",
                  gap: 1,
                }}
              >
                <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                  <Typography variant="caption" sx={{ fontWeight: 700 }}>
                    {otpStatus === "idle"
                      ? "A 6-digit code will be emailed to this address"
                      : otpStatus === "sending"
                      ? "Sending verification code..."
                      : otpStatus === "verifying"
                      ? "Checking code..."
                      : otpStatus === "error"
                      ? "Verification code could not be sent"
                      : `6-digit code sent to ${formData.email.trim()}`}
                  </Typography>
                  {otpStatus === "idle" && (
                    <Button
                      size="small"
                      variant="text"
                      onClick={() => void handleSendOtp()}
                      sx={{ minWidth: 0, whiteSpace: "nowrap", fontSize: "0.72rem" }}
                    >
                      Send code
                    </Button>
                  )}
                  {otpStatus === "sent" && (
                    <Button
                      size="small"
                      variant="text"
                      disabled={resendIn > 0}
                      onClick={() => void handleSendOtp()}
                      sx={{ minWidth: 0, whiteSpace: "nowrap", fontSize: "0.72rem" }}
                    >
                      {resendIn > 0 ? `Resend in ${resendIn}s` : "Resend code"}
                    </Button>
                  )}
                  {otpStatus === "error" && (
                    <Button
                      size="small"
                      variant="text"
                      onClick={() => void handleSendOtp()}
                      sx={{ minWidth: 0, whiteSpace: "nowrap", fontSize: "0.72rem" }}
                    >
                      Try again
                    </Button>
                  )}
                </Box>

                {(otpStatus === "sent" || otpStatus === "verifying") && (
                  <TextField
                    label="6-digit verification code"
                    value={otpCode}
                    onChange={handleOtpChange}
                    inputMode="numeric"
                    placeholder="e.g. 482913"
                    size="small"
                    error={Boolean(otpError)}
                    helperText={otpError || "Auto-checks when you type the 6th digit. Valid for 10 minutes."}
                    slotProps={{
                      htmlInput: { maxLength: 6, inputMode: "numeric", autoComplete: "one-time-code" },
                      input: { sx: { letterSpacing: "0.4em", fontWeight: 700 } },
                    }}
                  />
                )}
                {otpStatus === "error" && (
                  <Typography variant="caption" sx={{ color: "error.main" }}>
                    {otpError || "Could not send the verification code. Try again."}
                  </Typography>
                )}
              </Box>
            )}

            {otpStatus === "verified" && formData.email.trim() === verifiedEmail && (
              <Alert severity="success" variant="outlined" sx={{ py: 0.5, fontSize: "0.8rem" }}>
                Email verified — you can continue.
              </Alert>
            )}

            <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 2 }}>
              <TextField
                label="WhatsApp / Mobile Number"
                size="small"
                fullWidth
                value={formData.phone}
                onChange={(e) => {
                  const digits = e.target.value.replace(/\D/g, "");
                  const next = digits.length > 10 ? normalizePhone(digits) : digits;
                  setFormData({ ...formData, phone: next.slice(0, 10) });
                }}
                error={Boolean(formErrors.phone)}
                helperText={formErrors.phone || "10 digits, digits only"}
                placeholder="10-digit number"
                slotProps={{ htmlInput: { inputMode: "numeric", maxLength: 10, autoComplete: "tel" } }}
                required
              />
              <TextField
                label="Current Location / City"
                size="small"
                fullWidth
                value={formData.city}
                onChange={(e) => setFormData({ ...formData, city: e.target.value })}
                error={Boolean(formErrors.city)}
                helperText={formErrors.city}
                placeholder="e.g. Bengaluru, Pune, Delhi NCR"
                required
              />
            </Box>

            <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 2 }}>
              <TextField
                select
                label="Educational Qualification"
                size="small"
                fullWidth
                value={formData.domain}
                onChange={(e) => setFormData({ ...formData, domain: e.target.value })}
                error={Boolean(formErrors.domain)}
                helperText={formErrors.domain}
                required
              >
                <MenuItem value="Matriculation (10th Standard / SSC)">Matriculation (10th Standard / SSC)</MenuItem>
                <MenuItem value="Intermediate (10+2 / 12th / HSC)">Intermediate (10+2 / 12th / HSC)</MenuItem>
                <MenuItem value="Diploma (Mechanical / Automobile / Tech)">Diploma (Mechanical / Automobile / Tech)</MenuItem>
                <MenuItem value="Diploma (Electrical / Electronics)">Diploma (Electrical / Electronics)</MenuItem>
                <MenuItem value="ITI (Fitter / Turner / Machinist / CNC)">ITI (Fitter / Turner / Machinist / CNC)</MenuItem>
                <MenuItem value="B.E. / B.Tech (Mechanical / Automobile)">B.E. / B.Tech (Mechanical / Automobile)</MenuItem>
                <MenuItem value="B.E. / B.Tech (Electrical / Electronics / CS)">B.E. / B.Tech (Electrical / Electronics / CS)</MenuItem>
                <MenuItem value="General Graduate (BA / B.Com / B.Sc)">General Graduate (BA / B.Com / B.Sc)</MenuItem>
                <MenuItem value="Post Graduate / Master's Degree">Post Graduate / Master's Degree</MenuItem>
              </TextField>

              <TextField
                select
                label="Passing / Experience Status"
                size="small"
                fullWidth
                value={formData.experience}
                onChange={(e) => setFormData({ ...formData, experience: e.target.value })}
                error={Boolean(formErrors.experience)}
                helperText={formErrors.experience}
                required
              >
                <MenuItem value="Fresher / Apprentice Cohort">Fresher / Apprentice Cohort</MenuItem>
                <MenuItem value="1 Year Technical Experience">1 Year Technical Experience</MenuItem>
                <MenuItem value="2-3 Years Industrial Experience">2-3 Years Industrial Experience</MenuItem>
                <MenuItem value="3+ Years Senior Technician">3+ Years Senior Technician</MenuItem>
              </TextField>
            </Box>
          </Box>
        )}

        {/* STEP 1: LIVE WEBCAM PHOTO ID */}
        {activeStep === 1 && (
          <Box sx={{ textAlign: "center" }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 700 }} gutterBottom>
              Live Identity Snapshot
            </Typography>
            <Typography variant="body2" sx={{ color: "text.secondary", mb: 2 }}>
              Our proctored testing engine matches your face during the assessment to verify test integrity.
            </Typography>

            {cameraError && (
              <Alert severity="warning" variant="outlined" sx={{ mb: 2, textAlign: "left" }}>
                {cameraError}
              </Alert>
            )}

            <Box
              sx={{
                width: "100%",
                maxWidth: 420,
                height: 280,
                mx: "auto",
                borderRadius: 2,
                overflow: "hidden",
                border: "2px dashed",
                borderColor: capturedPhoto ? "#15803d" : "primary.main",
                bgcolor: "#172b38",
                position: "relative",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {!capturedPhoto ? (
                <>
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    style={{
                      width: "100%",
                      height: "100%",
                      objectFit: "cover",
                    }}
                  />
                  <Chip
                    icon={<VideocamIcon style={{ fontSize: 14, color: "#ef4444" }} />}
                    label="Live Preview"
                    size="small"
                    sx={{
                      position: "absolute",
                      top: 10,
                      left: 10,
                      bgcolor: "rgba(0,0,0,0.7)",
                      color: "white",
                      fontSize: "0.7rem",
                    }}
                  />

                  {/* Face Alignment Oval Guide */}
                  <Box
                    sx={{
                      position: "absolute",
                      width: "55%",
                      height: "75%",
                      border: "3px solid",
                      borderColor:
                        faceResult?.status === "multiple_faces"
                          ? "#ef4444"
                          : canCapture
                          ? "#10b981"
                          : "#f59e0b",
                      borderRadius: "50%",
                      pointerEvents: "none",
                      boxShadow: canCapture
                        ? "0 0 24px rgba(16, 185, 129, 0.6), inset 0 0 16px rgba(16, 185, 129, 0.2)"
                        : "0 0 12px rgba(245, 158, 11, 0.3)",
                      transition: "all 0.25s ease",
                    }}
                  />

                  {/* Live Face Detection Status Chip */}
                  <Chip
                    icon={
                      canCapture ? (
                        <CheckCircleIcon style={{ fontSize: 14, color: "#ffffff" }} />
                      ) : (
                        <WarningAmberIcon style={{ fontSize: 14, color: "#ffffff" }} />
                      )
                    }
                    label={
                      faceResult?.status === "multiple_faces"
                        ? `Alert: ${faceResult.faceCount} Faces Detected`
                        : faceResult?.status === "camera_blocked"
                        ? "Camera Obstructed / Too Dark"
                        : faceResult?.status === "verified"
                        ? "Face Verified — Ready to Capture"
                        : canCapture
                        ? "Face Detected — Ready to Capture"
                        : "Align Face Inside the Guide"
                    }
                    size="small"
                    color={
                      faceResult?.status === "multiple_faces"
                        ? "error"
                        : canCapture
                        ? "success"
                        : "warning"
                    }
                    sx={{
                      position: "absolute",
                      bottom: 12,
                      fontWeight: 700,
                      fontSize: "0.74rem",
                      boxShadow: "0 2px 10px rgba(0,0,0,0.5)",
                    }}
                  />
                </>
              ) : (
                <Box
                  component="img"
                  src={capturedPhoto}
                  alt="Captured Photo"
                  sx={{ width: "100%", height: "100%", objectFit: "cover" }}
                />
              )}
            </Box>
            <canvas ref={canvasRef} style={{ display: "none" }} />

            <Box sx={{ mt: 2.5, display: "flex", justifyContent: "center", gap: 2 }}>
              {!capturedPhoto ? (
                <Button
                  variant="contained"
                  color={canCapture ? "success" : "primary"}
                  startIcon={<PhotoCameraIcon />}
                  onClick={capturePhoto}
                  disabled={!canCapture}
                  sx={{
                    px: 3.5,
                    py: 1,
                    fontWeight: 700,
                    boxShadow: canCapture ? "0 4px 14px rgba(16, 185, 129, 0.4)" : "none",
                  }}
                >
                  {faceResult?.status === "multiple_faces"
                    ? "Multiple Faces Detected"
                    : faceResult?.status === "camera_blocked"
                    ? "Camera Obstructed"
                    : canCapture
                    ? "Capture Photo"
                    : "Align Face to Capture"}
                </Button>
              ) : (
                <Button
                  variant="outlined"
                  color="inherit"
                  startIcon={<RefreshIcon />}
                  onClick={retakePhoto}
                >
                  Retake Photo
                </Button>
              )}
            </Box>
          </Box>
        )}

        {/* STEP 2: PROGRAM SELECTION & RESUME */}
        {activeStep === 2 && (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <Box sx={{ textAlign: "center", mb: 0.5 }}>
              <Typography variant="subtitle1" sx={{ fontWeight: 700 }} gutterBottom>
                Select Program &amp; Upload Resume
              </Typography>
              <Typography variant="body2" sx={{ color: "text.secondary" }}>
                Choose your participation tier and attach your resume for your candidate dossier.
              </Typography>
            </Box>

            {/* Plan Selector */}
            <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "repeat(3, 1fr)" }, gap: 1.5 }}>
              <Paper
                variant="outlined"
                onClick={() => setSelectedPlan("starter_practice")}
                sx={{
                  p: 1.8,
                  borderRadius: 2,
                  cursor: "pointer",
                  border: "2px solid",
                  borderColor: selectedPlan === "starter_practice" ? "primary.main" : "divider",
                  bgcolor: selectedPlan === "starter_practice" ? "rgba(37, 99, 235, 0.05)" : "background.paper",
                  transition: "all 0.2s",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                }}
              >
                <div>
                  <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 0.8 }}>
                    <Typography variant="subtitle2" sx={{ fontWeight: 700, fontSize: "0.85rem" }}>
                      Starter Practice Pass
                    </Typography>
                    <Chip label="₹999" size="small" color="default" sx={{ fontWeight: 700, fontSize: "0.68rem" }} />
                  </Box>
                  <Typography variant="caption" sx={{ color: "text.secondary", display: "block", fontSize: "0.72rem", lineHeight: 1.35 }}>
                    Basic limited tests and resume check.
                  </Typography>
                </div>
              </Paper>

              <Paper
                variant="outlined"
                onClick={() => setSelectedPlan("pro_all_access")}
                sx={{
                  p: 1.8,
                  borderRadius: 2,
                  cursor: "pointer",
                  border: "2px solid",
                  borderColor: selectedPlan === "pro_all_access" ? "#10b981" : "divider",
                  bgcolor: selectedPlan === "pro_all_access" ? "rgba(16, 185, 129, 0.05)" : "background.paper",
                  transition: "all 0.2s",
                  position: "relative",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                }}
              >
                <div>
                  <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 0.8 }}>
                    <Typography variant="subtitle2" sx={{ fontWeight: 700, fontSize: "0.85rem", color: "#047857" }}>
                      Pro All-Access
                    </Typography>
                    <Chip label="₹4,999" size="small" color="success" sx={{ fontWeight: 700, fontSize: "0.68rem" }} />
                  </Box>
                  <Typography variant="caption" sx={{ color: "text.secondary", display: "block", fontSize: "0.72rem", lineHeight: 1.35 }}>
                    Weekly mocks, live mentorship &amp; direct 450+ HR referrals.
                  </Typography>
                </div>
              </Paper>

              <Paper
                variant="outlined"
                onClick={() => setSelectedPlan("mentorship_1on1")}
                sx={{
                  p: 1.8,
                  borderRadius: 2,
                  cursor: "pointer",
                  border: "2px solid",
                  borderColor: selectedPlan === "mentorship_1on1" ? "#d97706" : "divider",
                  bgcolor: selectedPlan === "mentorship_1on1" ? "rgba(217, 119, 6, 0.05)" : "background.paper",
                  transition: "all 0.2s",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                }}
              >
                <div>
                  <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 0.8 }}>
                    <Typography variant="subtitle2" sx={{ fontWeight: 700, fontSize: "0.85rem", color: "#b45309" }}>
                      1-on-1 Intensive
                    </Typography>
                    <Chip label="₹8,999" size="small" color="warning" sx={{ fontWeight: 700, fontSize: "0.68rem" }} />
                  </Box>
                  <Typography variant="caption" sx={{ color: "text.secondary", display: "block", fontSize: "0.72rem", lineHeight: 1.35 }}>
                    Dedicated senior industry mocks &amp; custom company targeting.
                  </Typography>
                </div>
              </Paper>
            </Box>

            {/* Resume Upload Box */}
            <Paper
              variant="outlined"
              sx={{
                p: 2.5,
                border: "2px dashed",
                borderColor: resumeFile ? "#15803d" : step2Submitted && !resumeFile ? "#ef4444" : "divider",
                borderRadius: 2,
                bgcolor: resumeFile ? "rgba(21, 128, 61, 0.05)" : step2Submitted && !resumeFile ? "rgba(239, 68, 68, 0.05)" : "background.paper",
                cursor: "pointer",
                textAlign: "center",
                transition: "all 0.2s",
                "&:hover": { borderColor: resumeFile ? "#15803d" : "primary.main" },
              }}
              component="label"
            >
              <input
                type="file"
                accept=".pdf,.doc,.docx"
                hidden
                onChange={(e) => {
                  if (e.target.files && e.target.files[0]) {
                    setResumeFile(e.target.files[0]);
                    if (saveError) setSaveError(null);
                  }
                }}
              />
              <Box sx={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 1.5 }}>
                <Box
                  sx={{
                    width: 38,
                    height: 38,
                    borderRadius: "50%",
                    bgcolor: resumeFile ? "rgba(16, 185, 129, 0.1)" : "rgba(37, 99, 235, 0.1)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    color: resumeFile ? "#10b981" : "primary.main",
                  }}
                >
                  {resumeFile ? <CheckCircleIcon fontSize="small" /> : <UploadFileIcon fontSize="small" />}
                </Box>
                <Box sx={{ textAlign: "left" }}>
                  {resumeFile ? (
                    <>
                      <Typography variant="subtitle2" sx={{ fontWeight: 700, color: "#34d399", fontSize: "0.85rem" }}>
                        {resumeFile.name}
                      </Typography>
                      <Typography variant="caption" sx={{ color: "text.secondary" }}>
                        {(resumeFile.size / (1024 * 1024)).toFixed(2)} MB • Click to replace
                      </Typography>
                    </>
                  ) : (
                    <>
                      <Typography variant="subtitle2" sx={{ fontWeight: 600, color: "text.primary", fontSize: "0.85rem" }}>
                        Attach Resume (PDF / DOCX) *
                      </Typography>
                      <Typography variant="caption" sx={{ color: "text.secondary" }}>
                        Compulsory for verified candidate dossier registration
                      </Typography>
                    </>
                  )}
                </Box>
              </Box>
            </Paper>

            {/* DPDP Consent */}
            <Box
              sx={{
                p: 1.5,
                borderRadius: 2,
                bgcolor: step2Submitted && !consentAgreed ? "rgba(239, 68, 68, 0.05)" : "#f8fafc",
                border: "1px solid",
                borderColor: step2Submitted && !consentAgreed ? "#ef4444" : "divider",
                display: "flex",
                alignItems: "flex-start",
                gap: 1.5,
                transition: "all 0.2s",
              }}
            >
              <input
                type="checkbox"
                id="dpdp-consent"
                checked={consentAgreed}
                onChange={(e) => {
                  setConsentAgreed(e.target.checked);
                  if (saveError) setSaveError(null);
                }}
                style={{ marginTop: 3, cursor: "pointer" }}
              />
              <Typography variant="caption" sx={{ color: "text.secondary", lineHeight: 1.4 }} component="label" htmlFor="dpdp-consent">
                <strong>Data Processing &amp; Terms Consent:</strong> I agree to the processing of my proctoring data and assessment scores in full compliance with the Digital Personal Data Protection (DPDP) Act 2023. I understand that the program fee covers weekly mock tests, live mentorship, and resume curation, with complimentary direct referrals to fast-hiring HR partner networks.
              </Typography>
            </Box>

            {saveError && (
              <Alert severity="error" variant="outlined" sx={{ py: 0.5, fontSize: "0.82rem" }}>
                {saveError}
              </Alert>
            )}
          </Box>
        )}

        {/* STEP 3: SECURE PAYMENT — account is created only after PayU verifies the payment */}
        {activeStep === 3 && (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <Box sx={{ textAlign: "center", mb: 0.5 }}>
              <Typography variant="subtitle1" sx={{ fontWeight: 700 }} gutterBottom>
                Pay Securely with PayU
              </Typography>
              <Typography variant="body2" sx={{ color: "text.secondary" }}>
                You will be redirected to PayU&apos;s secure checkout. Your account is
                created only after PayU confirms the payment.
              </Typography>
            </Box>

            {/* Amount + Selected plan */}
            <Paper
              variant="outlined"
              sx={{
                p: 2,
                borderRadius: 2,
                borderColor: "divider",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 2,
              }}
            >
              <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, minWidth: 0 }}>
                <Box
                  sx={{
                    width: 40,
                    height: 40,
                    borderRadius: 2,
                    bgcolor: "rgba(64, 95, 226, 0.1)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    color: "#405FE2",
                    flexShrink: 0,
                  }}
                >
                  <LockIcon sx={{ fontSize: 22 }} />
                </Box>
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="body2" sx={{ fontWeight: 700 }}>
                    {PLAN_META[selectedPlan].name}
                  </Typography>
                </Box>
              </Box>
              <Typography variant="h5" sx={{ fontWeight: 800, color: "primary.main", whiteSpace: "nowrap" }}>
                ₹{PLAN_META[selectedPlan].amountInr.toLocaleString("en-IN")}
              </Typography>
            </Paper>

            {/* What happens next */}
            <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
              {[
                "Complete the payment on PayU — UPI, cards, net banking and wallets are supported",
                "You return to CareerLoop automatically and your account is created from the details you entered",
                "If anything is deducted without the account being created, write to mail@m.careerloop.co.in with your PayU transaction ID",
              ].map((line) => (
                <Box key={line} sx={{ display: "flex", alignItems: "flex-start", gap: 1 }}>
                  <CheckCircleIcon sx={{ fontSize: 16, color: "#10b981", mt: 0.2 }} />
                  <Typography variant="caption" sx={{ color: "text.secondary", lineHeight: 1.5 }}>
                    {line}
                  </Typography>
                </Box>
              ))}
            </Box>

            {saveError && (
              <Alert severity="error" variant="outlined" sx={{ py: 0.5, fontSize: "0.82rem" }}>
                {saveError}
              </Alert>
            )}

            <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.5 }}>
              <WarningAmberIcon sx={{ fontSize: 14, color: "warning.main", mt: 0.25 }} />
              <Typography variant="caption" color="text.secondary">
                CareerLoop never sees or stores your card or UPI PIN — payment is handled entirely by PayU India.
              </Typography>
            </Box>
          </Box>
        )}
      </DialogContent>

      {/* Dialog Actions */}
      <DialogActions sx={{ px: 3, pb: 2.5, pt: 1, justifyContent: "space-between" }}>
        {activeStep > 0 && activeStep < 4 ? (
          <Button
            onClick={() => setActiveStep((prev) => prev - 1)}
            variant="text"
            color="inherit"
            disabled={isSaving}
          >
            Back
          </Button>
        ) : (
          <Box />
        )}

        {activeStep === 0 && (
          <Button
            variant="contained"
            color="primary"
            onClick={handleValidateStep0}
            disabled={checkingAvailability}
            endIcon={checkingAvailability ? <CircularProgress size={18} color="inherit" /> : <ArrowForwardIcon />}
          >
            {checkingAvailability ? "Checking email & mobile..." : "Next: Verify Photo ID"}
          </Button>
        )}

        {activeStep === 1 && (
          <Button
            variant="contained"
            color="primary"
            onClick={handleValidateStep1}
            disabled={!capturedPhoto}
            endIcon={<ArrowForwardIcon />}
          >
            Next: Program &amp; Consent
          </Button>
        )}

        {activeStep === 2 && (
          <Button
            variant="contained"
            color="primary"
            onClick={handleValidateStep2}
            sx={{
              bgcolor: "#405FE2",
              color: "#ffffff",
              fontWeight: 700,
              px: 3,
              "&:hover": { bgcolor: "#2843be" },
            }}
            endIcon={<ArrowForwardIcon />}
          >
            Continue to Payment
          </Button>
        )}

        {activeStep === 3 && (
          <Button
            variant="contained"
            color="primary"
            onClick={handlePayWithPayu}
            disabled={isSaving}
            sx={{
              bgcolor: "#405FE2",
              color: "#ffffff",
              fontWeight: 700,
              px: 3,
              "&:hover": { bgcolor: "#2843be" },
            }}
            endIcon={isSaving ? <CircularProgress size={18} color="inherit" /> : <LockIcon />}
          >
            {isSaving
              ? "Handing off to PayU..."
              : `Pay ₹${PLAN_META[selectedPlan].amountInr.toLocaleString("en-IN")} with PayU`}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
