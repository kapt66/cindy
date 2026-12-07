import { Forward } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { type CollabPerson, useCollabAction } from './sessionCollab';
import { useCollabText } from './useCollabText';

export interface HumanChatBubbleProps {
  message: {
    id: string;
    role: 'human_chat';
    sender: Pick<CollabPerson, 'name' | 'avatarUrl'>;
    createdAt: string;
    text: string;
  };
  onForwardToAI(messageId: string): Promise<void>;
}

export function HumanChatBubble({ message, onForwardToAI }: HumanChatBubbleProps) {
  const text = useCollabText();
  const action = useCollabAction();
  const { i18n } = useTranslation();
  const date = new Date(message.createdAt);
  return <article className="group flex items-start gap-2 py-1.5">
    {message.sender.avatarUrl ? <img src={message.sender.avatarUrl} alt="" className="size-6 shrink-0 rounded-full object-cover" /> :
      <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs">{Array.from(message.sender.name)[0]}</span>}
    <div className="min-w-0 space-y-1">
      <header className="flex items-baseline gap-2 text-xs"><span className="font-medium">{message.sender.name}</span>
        <time className="text-muted-foreground" dateTime={message.createdAt} title={date.toLocaleString(i18n.language)}>{date.toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' })}</time>
      </header>
      <div className="flex items-start gap-1"><p className="min-w-0 whitespace-pre-wrap break-words rounded-lg bg-muted px-2.5 py-1.5 text-sm">{message.text}</p>
        <Button variant="secondary" tone="quiet" size="sm" className="size-7 shrink-0 p-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
          disabled={action.busy} aria-label={text('forward')} title={text('forward')} onClick={() => void action.run(() => onForwardToAI(message.id))}>
          <Forward size={14} aria-hidden />
        </Button>
      </div>
      {action.failed && <p role="alert" className="text-xs text-destructive">{text('failed')}</p>}
    </div>
  </article>;
}
