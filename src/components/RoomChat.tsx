import React, { useEffect, useRef, useState } from 'react';
import { MessageSquare, Send } from 'lucide-react';
import type { LobbyChatMessage } from '../engine/gameTypes';

interface RoomChatProps {
  messages: readonly LobbyChatMessage[];
  onSend: (text: string) => void;
  disabledReason?: string;
  inMatch?: boolean;
}

export const RoomChat = React.memo(function RoomChat({ messages, onSend, disabledReason, inMatch }: RoomChatProps) {
  const [draft, setDraft] = useState('');
  const [expanded, setExpanded] = useState(!inMatch);
  const scrollRef = useRef<HTMLDivElement>(null);
  const latestMessage = messages.at(-1);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [latestMessage, expanded]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (disabledReason || !draft.trim()) return;
    onSend(draft.trim());
    setDraft('');
  };

  const title = <><MessageSquare aria-hidden="true" className="w-4 h-4 text-[#5a4fd8]" />{inMatch ? 'Trò chuyện' : 'Phòng Chờ'}</>;
  const titleClass = 'flex items-center gap-1.5 text-sm font-extrabold text-[#1d1a4a]';

  return (
    <section aria-label={inMatch ? 'Trò chuyện trong trận' : 'Trò chuyện phòng chờ'} data-room-chat
      className={inMatch ? 'pointer-events-auto sk-panel-sm px-3 py-2 min-w-0 max-w-full w-fit' : 'sk-panel-soft p-3.5'}>
      {inMatch ? (
        <button type="button" aria-expanded={expanded} className={`${titleClass} cursor-pointer`} onClick={() => setExpanded(!expanded)}>
          {title}
        </button>
      ) : <div className={titleClass}>{title}</div>}
      {expanded && (
        <div className={`mt-2 space-y-2 ${inMatch ? 'w-72 max-w-full' : ''}`}>
          <div ref={scrollRef} role="log" aria-label="Tin nhắn" className={`${inMatch ? 'h-24 max-h-[18dvh]' : 'h-36'} overflow-y-auto sk-scroll rounded-xl border-2 border-[#1d1a4a] bg-white px-3 py-2 space-y-1.5`}>
            {messages.length === 0 && <p className="text-xs font-semibold text-[#8580b0]">Chưa có tin nhắn.</p>}
            {messages.map((m) => m.system ? (
              <div key={m.id} className="text-[11px] font-bold italic text-[#756fa6]">{m.text}</div>
            ) : (
              <div key={m.id} className="text-xs leading-snug wrap-break-word">
                <span className="inline-block w-2 h-2 rounded-full border border-[#1d1a4a] mr-1.5 align-middle" style={{ backgroundColor: m.senderColor }} />
                <span className="font-black text-[#1d1a4a] mr-1.5">{m.senderName}:</span>
                <span className="font-semibold text-[#312b6b]">{m.text}</span>
              </div>
            ))}
          </div>
          <form onSubmit={submit} className="flex items-center gap-2">
            <input type="text" value={draft} disabled={Boolean(disabledReason)} maxLength={180}
              onChange={(e) => setDraft(e.target.value)} placeholder={disabledReason ?? 'Nhắn tin…'} aria-label="Soạn tin nhắn"
              className="flex-1 min-w-0 px-3 py-2 rounded-xl border-2 border-[#1d1a4a] bg-white text-xs font-semibold text-[#1d1a4a] placeholder:text-[#8580b0] outline-none focus-visible:outline-[2.5px] focus-visible:outline-[#ff5fa8] disabled:bg-[#f2f0fa]" />
            <button type="submit" disabled={Boolean(disabledReason) || !draft.trim()} aria-label="Gửi tin nhắn"
              className="px-3 py-2 rounded-xl border-2 border-[#1d1a4a] bg-[#8f8df7] hover:bg-[#7b78f2] text-white text-xs font-extrabold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed">
              <Send aria-hidden="true" className="w-3.5 h-3.5" /> Gửi
            </button>
          </form>
        </div>
      )}
    </section>
  );
});