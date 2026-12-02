// Only act on a direct request paired with a creation receipt in the same turn.
// Keep the request and receipt anchored so a discussion of an issue or a quoted
// example cannot supply a title just because it contains a tracker identifier.
const chineseRequestLead =
  /^(?:请(?:你)?\s*)?(?:我们(?:一起来|来)\s*)?(?:先\s*)?(?:(?:帮我|给我|帮忙)\s*)?(?:(?:给|为)这(?:个|项)(?:功能|需求|任务)\s*)?/u;
const chineseCreation =
  /^(?:创建|新建|建)\s*(?:(?:一?个|一张|一条)\s*)?(?:新的?\s*)?(?:linear\s*)?(?:ticket\b|issue\b|工单)/iu;
const englishCreation =
  /^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:create|open|file)\s+(?:(?:a|an|the)\s+)?(?:new\s+)?(?:linear\s+)?(?:ticket|issue)\b/iu;

// An explicit naming instruction belongs to the user, including a request to
// keep the existing name. Leave the general-purpose rename tool to handle it.
const explicitNaming = [
  /(?:保留|保持|沿用|改|设置)[^，。；！？\n]{0,8}(?:会话|对话|聊天)的?(?:名|标题)/u,
  /(?:重命名|命名)(?:这个|本|该)?(?:会话|对话|聊天)/u,
  /(?:会话|对话|聊天)(?:的)?(?:名称?|标题)?\s*(?:叫|设为|设置为|改为|改成|改名|命名|保持|保留|不(?:用|要)?改)/u,
  /\b(?:keep|preserve|retain|leave|change|set) (?:(?:the|this|our|my|current|existing|original) )*(?:thread|chat|conversation)(?:'s)? (?:name|title)\b/iu,
  /\b(?:call|name|rename|title) (?:the|this|our|my) (?:thread|chat|conversation)\b/iu,
];

const chineseReceipt =
  /^(?:我(?:们)?\s*)?(?:已(?:经)?(?:成功)?|成功)(?:创建|新建)(?:了)?\s*(?:(?:linear\s*)?(?:工单|ticket\b|issue\b))?\s*[:：]?\s*/iu;
const englishReceipt =
  /^(?:(?:i|we)(?:'ve| have)?\s+)?(?:successfully\s+)?(?:created|opened|filed)\b(?:\s+(?:a |an |the )?(?:new )?(?:linear )?(?:ticket|issue)\b)?\s*[:：]?\s*/iu;

const ticketLabel = /^([A-Z][A-Z0-9]*-\d+)\s*[:：·—–-]\s*(\S.*)$/u;
const ticketLink =
  /^\[([^\]\n]+)\]\(https:\/\/linear\.app\/[^/\s)]+\/issue\/([A-Z][A-Z0-9]*-\d+)(?:\/[^\s)]*)?\)/iu;

const genericLinkLabel =
  /^(?:(?:view |open |the )?(?:linear )?(?:ticket|issue)|here|link|这里|链接|工单)$/iu;

function stripFencedExamples(text: string): string {
  return text.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|(?![\s\S]))/gmu, "");
}

export function formatTicketThreadTitle(identifier: string, title: string): string {
  return `${identifier}：${title}`;
}

function titleFromReceipt(receipt: string): string | null {
  // Markdown emphasis often wraps the entire receipt.
  const visible = receipt.replace(/^([*_]{2}|`)(.+?)\1/u, "$2");
  const link = ticketLink.exec(visible);
  const label = link?.[1] ?? visible;
  const idFromLink = link?.[2]?.toUpperCase();
  const labelled = ticketLabel.exec(label);
  if (link && !labelled && genericLinkLabel.test(label.trim())) return null;
  const idFromLabel = labelled?.[1] ?? /^([A-Z][A-Z0-9]*-\d+)$/u.exec(label)?.[1];
  if (idFromLink && idFromLabel && idFromLink !== idFromLabel) return null;

  const identifier = idFromLink ?? labelled?.[1];
  if (!identifier) return null;
  const rest = link ? visible.slice(link[0].length).trimStart() : "";
  // One creation clause can enumerate several issues. There is no single
  // ticket to select from that clause.
  if (/^(?:and\b|&|和|及|、|[,，]\s*(?:\[|[A-Z]+-\d))/iu.test(rest)) return null;

  const title =
    labelled?.[2] ?? (label === identifier ? /^[:：·—–-]\s*(.+)$/u.exec(rest)?.[1] : label);
  if (!title) return null;
  // A full link label delimits an exact tracker title even when it contains
  // punctuation. Unlinked text is only usable as a standalone title.
  const delimited = Boolean(link && label !== identifier);
  const display = title.trim();
  if (!delimited && /[。；;，]|\.\s|,\s|\b[A-Z][A-Z0-9]*-\d+\b/u.test(display)) return null;
  if (!display || display.length > 512 || /[\p{Cc}\p{Cf}]/u.test(display)) return null;
  return formatTicketThreadTitle(identifier, display);
}

export function requestsTicketCreation(userText: string): boolean {
  const prose = stripFencedExamples(userText);
  if (explicitNaming.some((pattern) => pattern.test(prose))) return false;
  return prose.split("\n").some((line) => {
    const text = line.trim();
    return englishCreation.test(text) || chineseCreation.test(text.replace(chineseRequestLead, ""));
  });
}

export function createdTicketThreadTitle(userText: string, assistantText: string): string | null {
  if (!requestsTicketCreation(userText)) return null;
  const titles = new Set<string>();
  for (const line of stripFencedExamples(assistantText).split(
    /\n|(?<=[。.!])(?=\s*(?:已|我(?:们)?已|created\b|i created\b))/iu,
  )) {
    const statement = line.trimStart().replace(/^[-*]\s+/u, "");
    const receipt = chineseReceipt.exec(statement) ?? englishReceipt.exec(statement);
    if (!receipt) continue;
    const title = titleFromReceipt(statement.slice(receipt[0].length));
    if (!title) return null;
    titles.add(title);
  }
  return titles.size === 1 ? [...titles][0]! : null;
}
