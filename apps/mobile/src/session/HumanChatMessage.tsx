import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/theme';
import { readHumanChat } from './sessionDiscussion';

export function HumanChatMessage({ content, createdAt }: { content: unknown; createdAt: string }) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const message = readHumanChat(content);
  if (message.kind === 'mode-changed') {
    return <Text style={{ color: colors.textTertiary, fontSize: 12, textAlign: 'center', paddingVertical: 5 }}>
      {t(message.mode === 'group' ? 'sharedTask.discussion.switchedToGroup' : 'sharedTask.discussion.switchedToAgent')}
    </Text>;
  }
  const date = new Date(createdAt);
  const time = Number.isFinite(date.getTime()) ? date.toLocaleTimeString(i18n.language, { hour: 'numeric', minute: '2-digit' }) : '';
  return <View style={{ alignItems: 'flex-start', gap: 4, paddingVertical: 5 }} testID="session.humanChatMessage">
    <Text style={{ color: colors.textSecondary, fontSize: 12, fontVariant: ['tabular-nums'] }}>
      {message.author || t('sharedTask.discussion.unknownAuthor')}{time ? ' · ' + time : ''}
    </Text>
    <View style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, backgroundColor: colors.surfaceChip }}>
      <Text selectable style={{ color: colors.textPrimary, fontSize: 14 }}>{message.text}</Text>
    </View>
  </View>;
}
