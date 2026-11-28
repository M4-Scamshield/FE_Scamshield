import { useEffect, useRef } from "react";

/** 오디오는 기존 PeerAudio에서만 재생한다. 화면을 닫아도 공유 중인 영상 트랙은 유지한다. */
export function ParticipantVideo({ stream, mirror }: { stream: MediaStream; mirror: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    el.play().catch(() => {});
    return () => { el.srcObject = null; };
  }, [stream]);
  return <video ref={ref} className="participant-video" data-mirror={mirror || undefined} autoPlay playsInline muted />;
}
