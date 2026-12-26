/**
 * 轻量 Markdown 渲染（不引入第三方依赖）。
 * 支持：# 标题、- / * 无序列表、1. 有序列表、**粗体**、`行内代码`、引用与段落。
 * 所有文本均以 React 文本节点渲染，不使用 dangerouslySetInnerHTML。
 */
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { ReactNode } from 'react';

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = re.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];
    if (token.startsWith('**')) {
      nodes.push(
        <Box component="strong" key={`${keyPrefix}-b-${index}`} sx={{ fontWeight: 700 }}>
          {token.slice(2, -2)}
        </Box>,
      );
    } else {
      nodes.push(
        <Box
          component="code"
          key={`${keyPrefix}-c-${index}`}
          sx={{ px: 0.5, py: 0.1, borderRadius: 0.5, bgcolor: 'rgba(255,255,255,0.08)', fontSize: '0.92em' }}
        >
          {token.slice(1, -1)}
        </Box>,
      );
    }
    last = match.index + token.length;
    index += 1;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export default function MarkdownText({ text }: { text: string }) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;

  const flushList = () => {
    if (!list) return;
    const current = list;
    list = null;
    blocks.push(
      <Box
        component={current.ordered ? 'ol' : 'ul'}
        key={`list-${blocks.length}`}
        sx={{ pl: 2.5, my: 0.75, '& li': { mb: 0.5, lineHeight: 1.8 } }}
      >
        {current.items.map((item, index) => (
          <li key={`li-${index}`}>{renderInline(item, `li-${blocks.length}-${index}`)}</li>
        ))}
      </Box>,
    );
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();

    const heading = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (heading) {
      flushList();
      const level = heading[1].length;
      blocks.push(
        <Typography
          key={`h-${blocks.length}`}
          variant={level <= 2 ? 'h6' : 'subtitle1'}
          sx={{ mt: blocks.length ? 1.5 : 0, mb: 0.75, fontWeight: 700 }}
        >
          {renderInline(heading[2], `h-${blocks.length}`)}
        </Typography>,
      );
      continue;
    }

    const ordered = /^(\d+)[.、)]\s+(.+)$/.exec(trimmed);
    const unordered = /^[-*•]\s+(.+)$/.exec(trimmed);
    if (ordered || unordered) {
      const isOrdered = Boolean(ordered);
      if (!list || list.ordered !== isOrdered) {
        flushList();
        list = { ordered: isOrdered, items: [] };
      }
      list.items.push(ordered ? ordered[2] : unordered![1]);
      continue;
    }

    flushList();
    if (!trimmed) continue;

    if (trimmed.startsWith('>')) {
      blocks.push(
        <Box
          key={`q-${blocks.length}`}
          sx={{ borderLeft: '3px solid', borderColor: 'divider', pl: 1.5, my: 0.75, color: 'text.secondary' }}
        >
          {renderInline(trimmed.replace(/^>\s?/, ''), `q-${blocks.length}`)}
        </Box>,
      );
      continue;
    }

    blocks.push(
      <Typography
        key={`p-${blocks.length}`}
        component="p"
        sx={{ my: 0.75, lineHeight: 1.9, whiteSpace: 'pre-wrap' }}
      >
        {renderInline(trimmed, `p-${blocks.length}`)}
      </Typography>,
    );
  }
  flushList();

  return <Box>{blocks}</Box>;
}
