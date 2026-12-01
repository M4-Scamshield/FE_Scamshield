import { forwardRef, useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { AnimatePresence, MotionConfig, motion, useIsPresent } from "motion/react";
import { flushSync } from "react-dom";
import { CameraIcon, CameraOffIcon, ChatIcon, HangupIcon, LinkIcon, MicIcon, MicOffIcon, PeopleIcon } from "../common/icons";
import type { CallStatus, ParticipantInfo } from "../../services/webrtc/MeshClient";
import type { useCall } from "../../hooks/call/useCall";
import { useAnalysis } from "../../hooks/analysis/useAnalysis";
import { AnalysisPanel } from "../analysis/AnalysisPanel";
import { TranscriptPanel } from "../analysis/TranscriptPanel";
import { BrandLogo } from "../common/BrandLogo";
import { useSpeaking } from "../../hooks/call/useSpeaking";
import { useActiveSpeaker } from "../../hooks/call/useActiveSpeaker";
import { useChatConversations } from "../../hooks/call/useChatConversations";
import { SoundSettings } from "./SoundSettings";
import { ChatPanel } from "./ChatPanel";
import { CallRiskBanner } from "./CallRiskBanner";
import { MiniCall } from "./MiniCall";
import { ParticipantVideo } from "./ParticipantVideo";
import { ParticipantSoundMenu, type SoundMenuTarget } from "./ParticipantSoundMenu";
import { DEFAULT_PEER_SOUND } from "../../hooks/call/useSoundSettings";
import type { UploaderState } from "../../services/analysis/PcmUploader";
import "./CallScreen.css";

const STATUS_TEXT: Record<CallStatus, string> = {
  idle: "대기",
  starting: "준비 중…",
  waiting: "다른 참가자를 기다리는 중",
  connecting: "연결 중…",
  connected: "통화 중",
  failed: "연결 실패",
  "room-full": "방이 가득 찼어요",
};

const PEER_STATE_TEXT: Record<RTCPeerConnectionState, string> = {
  new: "연결 준비",
  connecting: "연결 중",
  connected: "연결됨",
  disconnected: "끊김 · 재연결 중",
  failed: "연결 실패",
  closed: "종료",
};

type WatchState = "off" | "starting" | "listening" | "degraded" | "SUSPECT" | "WARN";

/** 실제 연결 상태로만 정한다. 음성이 분석 서버에 닿고 있을 때만 listening 이다 */
function watchState(analysis: ReturnType<typeof useAnalysis>): { state: WatchState; degraded: boolean } {
  const { status, tracks, streamDown, alert } = analysis;
  if (status !== "on" && status !== "starting") return { state: "off", degraded: false };
  const states = Object.values(tracks);
  const degraded = streamDown || analysis.stateDown || states.some((s) => s === "retrying" || s === "stopped" || s === "rejected");
  if (alert) return { state: alert.level, degraded };
  if (degraded) return { state: "degraded", degraded };
  return { state: states.includes("open") ? "listening" : "starting", degraded };
}

export function CallScreen({ call }: { call: ReturnType<typeof useCall> }) {
  const { status, joined, peers, muted, camera, error, hangup, toggleMute, toggleCamera } = call;
  const seconds = useCallTimer(status === "connected");
  const [copied, setCopied] = useState(false);
  const [analysisOpen, setAnalysisOpen] = useState(false);
  const [miniDismissed, setMiniDismissed] = useState(false);
  const [analysisView, setAnalysisView] = useState<"risk" | "findings">("risk");
  const viewTabs = useRef<(HTMLButtonElement | null)[]>([]);
  const [seenAnalysis, setSeenAnalysis] = useState<string | null>(null);
  const [warningOpen, setWarningOpen] = useState(false);
  const warned = useRef(false);
  const [transcriptSpeaker, setTranscriptSpeaker] = useState<string | null>(null);
  const revealTranscript = () => {
    flushSync(() => {
      setAnalysisView("findings");
      setTranscriptSpeaker(null);
    });
    document.getElementById("live-transcript")?.focus({ preventScroll: true });
  };
  const [chatOpen, setChatOpen] = useState(false);
  const chatButtonRef = useRef<HTMLButtonElement>(null);
  const chat = useChatConversations(call.messages, joined?.self.id, peers, chatOpen);
  const unreadChatCount = chat.unreadCount;
  const closeChat = () => {
    setChatOpen(false);
    chatButtonRef.current?.focus({ preventScroll: true });
  };
  const [speakerHighlight, setSpeakerHighlight] = useState<{ trackId: string; pulse: number; scrollToTile: boolean } | null>(null);
  const [soundMenuTarget, setSoundMenuTarget] = useState<SoundMenuTarget | null>(null);
  const activeSpeaker = useActiveSpeaker(joined?.self ?? null, peers);
  const miniIsMe = activeSpeaker.id === joined?.self.id;
  const miniPeer = peers.find((peer) => peer.info.id === activeSpeaker.id);
  const closeSoundMenu = useCallback(() => setSoundMenuTarget(null), []);
  const soundMenuIsMe = soundMenuTarget?.participantId === joined?.self.id;
  const soundMenuPeer = peers.find((peer) => peer.info.id === soundMenuTarget?.participantId);
  const soundMenuSetting = soundMenuPeer ? call.sound.peerSounds[soundMenuPeer.info.id] ?? DEFAULT_PEER_SOUND : DEFAULT_PEER_SOUND;

  useEffect(() => {
    if (soundMenuTarget && !soundMenuIsMe && !soundMenuPeer) closeSoundMenu();
  }, [soundMenuTarget, soundMenuIsMe, soundMenuPeer, closeSoundMenu]);
  const maxPeople = joined?.maxParticipants ?? 5;
  const participantCount = (joined ? 1 : 0) + peers.length;
  const galleryColumns = Math.min(2, Math.max(1, participantCount));
  const galleryStyle = {
    "--gallery-columns": galleryColumns,
    "--gallery-rows": Math.max(1, Math.ceil(participantCount / galleryColumns)),
  } as CSSProperties;
  const analysis = useAnalysis(call.micStream, joined, call.messages);
  const hasAnalysisResult = !!analysis.alert || !!analysis.action || !!analysis.progress.current || (analysis.status === "on" && analysis.judged.action === "OBSERVE" && !!analysis.judged.reason);
  const analysisResultKey = hasAnalysisResult ? JSON.stringify([analysis.alert?.eventSeq, analysis.action?.eventSeq, analysis.judged.reason, analysis.progress.current?.eventSeq]) : null;
  const analysisUnread = analysisResultKey !== null && analysisResultKey !== seenAnalysis && !(analysisOpen && analysisView === "findings");
  useEffect(() => {
    if (!analysisResultKey || (analysisOpen && analysisView === "findings")) setSeenAnalysis(analysisResultKey);
  }, [analysisResultKey, analysisOpen, analysisView]);
  useEffect(() => {
    if (analysis.status === "off" || analysis.status === "error") {
      warned.current = false;
      setWarningOpen(false);
    } else if (analysis.status === "on" && analysis.alert?.level === "WARN" && !warned.current) {
      warned.current = true;
      setWarningOpen(true);
      setSoundMenuTarget(null);
    }
  }, [analysis.status, analysis.alert?.level]);
  // 전사의 trackId = 참가자 id. 지금 방에 있는 사람만 타일 강조 대상
  const liveTracks = new Set([...(joined ? [joined.self.id] : []), ...peers.map((peer) => peer.info.id)]);
  const warningEvidence = new Set([...(analysis.alert?.evidenceSeqs ?? []), ...(analysis.alert?.findings ?? []).flatMap((finding) => finding.evidenceSeqs)]);
  const dangerousTracks = new Set(analysis.status === "on" && analysis.alert?.level === "WARN"
    ? analysis.lines.filter((line) => line.kind === "SPEECH" && warningEvidence.has(line.seq)
      && line.trackId !== joined?.self.id && liveTracks.has(line.trackId)).map((line) => line.trackId) : []);
  const highlightedSpeakerIsLive = speakerHighlight !== null && liveTracks.has(speakerHighlight.trackId);

  useEffect(() => {
    if (!speakerHighlight) return;
    if (analysis.status !== "on" || !highlightedSpeakerIsLive) {
      setSpeakerHighlight(null);
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (speakerHighlight.scrollToTile) {
        document.getElementById(`participant-${speakerHighlight.trackId}`)?.scrollIntoView({
          block: "nearest", inline: "nearest",
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
        });
      }
    });
    const timer = setTimeout(() => setSpeakerHighlight(null), 10000);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [speakerHighlight, analysis.status, highlightedSpeakerIsLive]);

  const highlightSpeaker = (trackId: string, scrollToTile = true) => {
    if (!liveTracks.has(trackId) || analysis.status !== "on") {
      setSpeakerHighlight(null);
      return;
    }
    setSpeakerHighlight((previous) => ({ trackId, pulse: (previous?.pulse ?? 0) + 1, scrollToTile }));
  };
  // 전사의 trackId(= 참가자 id) → 이름. 나간 사람의 말도 이름으로 남도록 지우지 않고 쌓는다
  const names = useRef(new Map<string, string>([["USER", "내 입력"]]));
  // 상대마다 들어온 순서로 색을 정해서 참가자 목록과 대화 기록에 같이 쓴다
  const colors = useRef(new Map<string, number>());
  if (joined) names.current.set(joined.self.id, `${joined.self.name} (나)`);
  for (const p of peers) {
    names.current.set(p.info.id, p.info.name);
    if (!colors.current.has(p.info.id)) colors.current.set(p.info.id, colors.current.size % 3);
  }
  const watch = watchState(analysis);
  const currentView = analysisOpen ? analysisView : "call";
  const changeView = (view: "call" | "risk" | "findings") => {
    setAnalysisOpen(view !== "call");
    if (view === "call") setMiniDismissed(false);
    if (view !== "call") {
      setAnalysisView(view);
      setWarningOpen(false);
    }
    setSoundMenuTarget(null);
  };

  const openAnalysis = () => {
    flushSync(() => {
      setAnalysisOpen(true);
      setAnalysisView("risk");
      setWarningOpen(false);
      setSoundMenuTarget(null);
    });
    document.getElementById("live-tab-risk")?.focus({ preventScroll: true });
    document.getElementById("call-live-analysis")?.scrollIntoView({ block: "nearest" });
  };

  const copyInvite = async () => {
    const url = `${location.origin}${location.pathname}?room=${encodeURIComponent(call.room)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      window.prompt("이 주소를 복사해서 상대에게 보내세요", url);
    }
  };

  return (
    <div className="call-layout" data-watch={watch.state} data-analysis-open={analysisOpen}>
      <section className="meeting" aria-label="통화 공간">
        <div className="meeting-head meeting-head-unified">
          <div className="meeting-navigation">
            <h2 id="call-brand-title" className="call-brand"><BrandLogo />ScamShield</h2>
            <div className="meeting-view-tabs" role="tablist" aria-label="통화 화면 보기">
              {(["call", "risk", "findings"] as const).map((view, index) => {
                const tabProps = {
                  ref: (node: HTMLButtonElement | null) => { viewTabs.current[index] = node; },
                  type: "button" as const, role: "tab", id: `live-tab-${view}`,
                  "aria-selected": currentView === view,
                  "aria-controls": view === "call" ? "call-gallery" : view === "risk" ? "live-analysis-risk" : "live-analysis-details",
                  tabIndex: currentView === view ? 0 : -1,
                  onClick: () => changeView(view),
                  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
                    const next = event.key === "Home" ? 0 : event.key === "End" ? 2 : event.key === "ArrowLeft" ? (index + 2) % 3 : event.key === "ArrowRight" ? (index + 1) % 3 : null;
                    if (next === null) return;
                    event.preventDefault();
                    changeView((["call", "risk", "findings"] as const)[next]);
                    viewTabs.current[next]?.focus();
                  },
                };
                return view === "call" ? <h1 key={view} className="room" title={call.room} aria-label={`회의룸: ${call.room}`}>
                  <button {...tabProps}><span>{call.room} 회의실</span></button>
                </h1> : <button key={view} {...tabProps} data-unread={view === "findings" && analysisUnread || undefined}>
                  {view === "risk" ? "실시간 위험도" : "AI 분석"}{view === "findings" && analysisUnread && <span className="live-tab-unread" aria-hidden="true" />}
                </button>;
              })}
            </div>
          </div>
          <div className="meeting-meta">
            <span className="status" data-status={status} data-testid="status">
              <span className="connection-dot" aria-hidden />
              <span className="status-message">{STATUS_TEXT[status]}{status === "waiting" && <span className="waiting-dots" aria-hidden="true"><span>.</span><span>.</span><span>.</span></span>}</span>
            </span>
            {status === "connected" && <span className="timer">{formatTime(seconds)}</span>}
          </div>
        </div>

        {warningOpen && analysis.status === "on" && analysis.alert?.level === "WARN" && <div className="meeting-warning-layer">
          <CallRiskBanner onClose={() => setWarningOpen(false)} onViewAnalysis={openAnalysis} />
        </div>}

        <div className="meeting-stage-area">
          <motion.div className="meeting-stage" layoutScroll>
            <div id="call-gallery" className="gallery-viewport" hidden={analysisOpen} role="tabpanel" aria-labelledby="live-tab-call">
              {participantCount > 0 ? (
                <MotionConfig reducedMotion="user" transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}>
                  <motion.ul layout className="people" data-testid="people" aria-label={`참가자 ${participantCount}명`} style={galleryStyle}>
                    <AnimatePresence initial={false} mode="popLayout">
                      {joined && (
                        <ParticipantTile
                          key={`self-${joined.self.id}`}
                          info={joined.self}
                          me
                          stream={call.micStream}
                          track={analysis.tracks[joined.self.id]}
                          muted={muted}
                          onVoiceChange={activeSpeaker.onVoiceChange}
                          soundMenuOpen={soundMenuIsMe && soundMenuTarget !== null}
                          onSoundMenu={setSoundMenuTarget}
                          evidencePulse={speakerHighlight?.trackId === joined.self.id ? speakerHighlight.pulse : undefined}
                          video={camera}
                        />
                      )}
                      {peers.map((p) => (
                        <ParticipantTile
                          key={`peer-${p.info.id}`}
                          info={p.info}
                          stream={p.stream}
                          state={PEER_STATE_TEXT[p.state]}
                          tone={p.state === "connected" ? "ok" : p.state === "failed" ? "bad" : "wait"}
                          color={colors.current.get(p.info.id)}
                          soundMenuOpen={soundMenuTarget?.participantId === p.info.id}
                          onSoundMenu={setSoundMenuTarget}
                          evidencePulse={speakerHighlight?.trackId === p.info.id ? speakerHighlight.pulse : undefined}
                          danger={dangerousTracks.has(p.info.id)}
                          video={p.video}
                          muted={p.muted}
                          onVoiceChange={activeSpeaker.onVoiceChange}
                        />
                      ))}
                    </AnimatePresence>
                  </motion.ul>
                </MotionConfig>
              ) : <p className="meeting-wait" role="status">통화 공간에 연결하고 있어요…</p>}
            </div>
            {status === "failed" && <p className="meeting-notice">통화 연결이 끊겼어요. 네트워크 연결을 확인하고 다시 입장해 주세요.</p>}
            {error && <p className="error meeting-notice" role="alert">{error}</p>}
            {joined && participantCount === 1 && <p className="meeting-caption">아직 나만 있어요. 초대 링크를 공유해 통화를 시작하세요.</p>}
            <div id="call-live-analysis" className="live-analysis-container" hidden={!analysisOpen}>
              {watch.degraded && <p className="watch-warn" role="status">분석 연결이 끊겼어요 · 재연결 중</p>}
              <AnalysisPanel analysis={analysis} names={names.current} onSelectSpeaker={(trackId) => highlightSpeaker(trackId, false)} onRevealTranscript={revealTranscript}
                view={analysisView} visible={analysisOpen}
                callTime={status === "connected" ? formatTime(seconds) : null} participants={{ count: participantCount, max: maxPeople }}
                transcript={<TranscriptPanel
                  hidden={analysisView !== "findings"}
                  selfId={joined?.self.id} selectedSpeaker={transcriptSpeaker} onSelectFilter={setTranscriptSpeaker}
                  active={analysis.status === "on"} lines={analysis.lines} names={names.current} colors={colors.current}
                  evidence={[...warningEvidence, ...analysis.warnings.flatMap((w) => [...(w.evidenceSeqs ?? []), ...(w.findings ?? []).flatMap((f) => f.evidenceSeqs)])]}
                  context={analysis.warnings.flatMap((w) => [...(w.contextSeqs ?? []), ...(w.findings ?? []).flatMap((f) => f.contextSeqs ?? [])])}
                  progress={analysis.progress} liveTracks={liveTracks} onSelectSpeaker={highlightSpeaker}
                />}
              />
            </div>
          </motion.div>

          <MiniCall open={analysisOpen && !miniDismissed} chatOpen={chatOpen}
            participant={miniIsMe ? joined?.self ?? null : miniPeer?.info ?? null}
            video={miniIsMe ? camera : miniPeer?.video ?? null} me={miniIsMe}
            muted={miniIsMe ? muted : miniPeer?.muted ?? false}
            speaking={activeSpeaker.speaking}
            danger={activeSpeaker.id !== null && dangerousTracks.has(activeSpeaker.id)}
            onReturn={() => {
              changeView("call");
              viewTabs.current[0]?.focus({ preventScroll: true });
            }}
            onClose={() => {
              setMiniDismissed(true);
              viewTabs.current[analysisView === "risk" ? 1 : 2]?.focus({ preventScroll: true });
            }} />
          <ChatPanel open={chatOpen} chat={chat} selfId={joined?.self.id} ready={call.chatReady}
            checks={analysis.chatChecks} onRetryCheck={analysis.retryChatCheck}
            onSend={call.sendChat} onClose={closeChat} />
        </div>

        <div className="meeting-toolbar" role="group" aria-label="통화 제어">
          <div className="toolbar-session">
            <div className="toolbar-people"><PeopleIcon /><span><span className="toolbar-people-label">참가자 </span><strong>{participantCount}</strong><span className="capacity"> / {maxPeople}</span></span></div>
            <div className="live-protection-control call-protection-control">
              <span id="call-ai-protection-label" className="live-protection-label">실시간 보호</span>
              <button type="button" className="live-protection-switch" role="switch" aria-labelledby="call-ai-protection-label"
                aria-checked={analysis.status === "on" || analysis.status === "starting"} data-testid="analysis-toggle"
                disabled={analysis.status === "starting"} onClick={analysis.status === "on" ? analysis.disable : analysis.enable}>
                <span className="protection-switch-knob" />
              </button>
            </div>
          </div>
          <div className="controls">
            <button className="round" data-active={muted} onClick={toggleMute} aria-pressed={muted} aria-label={muted ? "음소거 해제" : "음소거"} title={muted ? "음소거 해제" : "음소거"}>
              {muted ? <MicOffIcon /> : <MicIcon />}
            </button>
            <SoundSettings call={call} />
            <button className="round camera-control" onClick={toggleCamera} data-active={!!camera} aria-pressed={!!camera} aria-label={camera ? "카메라 끄기" : "카메라 켜기"} title={camera ? "카메라 끄기" : "카메라 켜기"}>
              {camera ? <CameraIcon /> : <CameraOffIcon />}
            </button>
            <button ref={chatButtonRef} type="button" className="round chat-toggle" data-active={chatOpen}
              onClick={() => setChatOpen((open) => !open)} aria-expanded={chatOpen} aria-controls="call-chat-panel"
              aria-label={chatOpen ? "채팅 닫기" : "채팅 열기"} title={chatOpen ? "채팅 닫기" : "채팅 열기"}>
              <ChatIcon />{unreadChatCount > 0 && <span className="chat-unread" aria-hidden="true">{unreadChatCount > 99 ? "99+" : unreadChatCount}</span>}
              <span className="chat-unread-announcement" role="status">{unreadChatCount > 0 ? `읽지 않은 채팅 ${unreadChatCount}개` : ""}</span>
            </button>
            <button className="round" onClick={copyInvite} data-active={copied} aria-label="초대 링크 복사" title={copied ? "복사 완료" : "초대 링크 복사"}>
              <LinkIcon /><span className="invite-feedback" role="status">{copied ? "초대 링크가 복사되었습니다" : ""}</span>
            </button>
          </div>
          <button className="leave-button" onClick={hangup} aria-label="통화 나가기"><HangupIcon /><span>나가기</span></button>
        </div>
        {/* 상대마다 소리 내는 요소. 화면에는 안 보인다 */}
        {peers.map((p) => {
          const setting = call.sound.peerSounds[p.info.id] ?? DEFAULT_PEER_SOUND;
          return <PeerAudio
            key={p.info.id} stream={p.stream}
            volume={setting.volume}
            muted={setting.muted}
          />;
        })}
      </section>

      {soundMenuTarget && (soundMenuIsMe || soundMenuPeer) && <ParticipantSoundMenu
        target={soundMenuTarget} onClose={closeSoundMenu}
        label={soundMenuIsMe ? "내 마이크" : soundMenuPeer!.info.name}
        value={soundMenuIsMe ? call.sound.microphoneVolume : soundMenuSetting.volume}
        max={soundMenuIsMe ? 2 : 1}
        muted={soundMenuIsMe ? muted : soundMenuSetting.muted}
        microphone={soundMenuIsMe}
        onChange={soundMenuIsMe ? call.sound.setMicrophoneVolume : (volume) => call.sound.setPeerVolume(soundMenuPeer!.info.id, volume)}
        onToggleMute={soundMenuIsMe ? toggleMute : () => call.sound.togglePeerMute(soundMenuPeer!.info.id)}
      />}
    </div>
  );
}

interface ParticipantTileProps {
  info: ParticipantInfo;
  state?: string;
  stream: MediaStream | null;
  track?: UploaderState;
  color?: number;
  me?: boolean;
  tone?: string;
  muted?: boolean;
  soundMenuOpen: boolean;
  onSoundMenu: (target: SoundMenuTarget) => void;
  evidencePulse?: number;
  danger?: boolean;
  video?: MediaStream | null;
  onVoiceChange: (id: string, speaking: boolean, startedAt: number | null) => void;
}

// popLayout 이 퇴장할 카드의 위치를 보존할 수 있도록 실제 li 에 ref 를 전달한다.
const ParticipantTile = forwardRef<HTMLLIElement, ParticipantTileProps>(function ParticipantTile({
  info,
  state,
  stream,
  track,
  color,
  me = false,
  tone = "me",
  muted = false,
  soundMenuOpen,
  onSoundMenu,
  evidencePulse,
  danger = false,
  video = null,
  onVoiceChange,
}, ref) {
  const present = useIsPresent();
  const voice = useSpeaking(present && !muted ? stream : null);
  useEffect(() => {
    onVoiceChange(info.id, voice.speaking, voice.startedAt);
  }, [info.id, voice.speaking, voice.startedAt, onVoiceChange]);
  return (
    <motion.li
      ref={ref}
      layout
      initial={{ opacity: 0, scale: 0.94 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.18 } }}
      className="person"
      id={`participant-${info.id}`}
      data-tone={tone}
      data-color={color}
      data-track={track}
      data-speaking={voice.speaking || undefined}
      data-evidence-active={evidencePulse !== undefined || undefined}
      data-risk={danger ? "danger" : undefined}
      data-testid={`person-${info.id}`}
      data-video={video ? "on" : undefined}
      data-muted={muted || undefined}
      aria-hidden={!present || undefined}
      tabIndex={present ? 0 : -1}
      aria-label={`${info.name}${me ? " (나)" : ""} 사운드 설정`}
      aria-haspopup="dialog"
      aria-expanded={soundMenuOpen}
      aria-controls={soundMenuOpen ? "participant-sound-menu" : undefined}
      onContextMenu={(event) => {
        if (!present) return;
        event.preventDefault();
        const bounds = event.currentTarget.getBoundingClientRect();
        onSoundMenu({
          participantId: info.id,
          x: Number.isFinite(event.clientX) ? event.clientX : bounds.left + bounds.width / 2,
          y: Number.isFinite(event.clientY) ? event.clientY : bounds.top + bounds.height / 2,
          trigger: event.currentTarget,
        });
      }}
      onKeyDown={(event) => {
        if (!present || (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))) return;
        event.preventDefault();
        const bounds = event.currentTarget.getBoundingClientRect();
        onSoundMenu({ participantId: info.id, x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2, trigger: event.currentTarget });
      }}
      style={{ pointerEvents: present ? undefined : "none", "--voice-level": voice.level } as CSSProperties}
    >
      <div className="participant-surface">
        {video && <ParticipantVideo stream={video} mirror={me} />}
        {evidencePulse !== undefined && <span key={evidencePulse} className="speaker-warning-highlight" aria-hidden />}
        <motion.div layout="position" className="participant-placeholder"><span className="initial" aria-hidden>{Array.from(info.name)[0]}</span></motion.div>
        <motion.div layout="position" className="participant-bottom">
          <span className="pname">{muted ? <MicOffIcon /> : <MicIcon />}<span className="participant-name" title={info.name}>{info.name}</span>{me && <span className="me">(나)</span>}</span>
          {danger && <span className="participant-risk-label">위험 발화 감지</span>}
        </motion.div>
        {state && <span className="pstate">{state}</span>}
      </div>
    </motion.li>
  );
});

function PeerAudio({ stream, volume, muted }: { stream: MediaStream | null; volume: number; muted: boolean }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const audio = ref.current;
    if (!audio) return;
    audio.srcObject = stream;
    if (stream) audio.play().catch(() => {});
    return () => {
      audio.pause();
      audio.srcObject = null;
    };
  }, [stream]);
  useEffect(() => {
    if (ref.current) ref.current.volume = volume;
  }, [volume]);
  return <audio ref={ref} autoPlay muted={muted} />;
}

/** 통화가 연결된 동안 흐른 시간(초) */
function useCallTimer(running: boolean): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!running) return;
    const startedAt = Date.now();
    setSeconds(0);
    const id = setInterval(() => setSeconds(Math.floor((Date.now() - startedAt) / 1000)), 500);
    return () => clearInterval(id);
  }, [running]);
  return seconds;
}

function formatTime(total: number): string {
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
