// Lightweight keyword FAQ search over the six questions published on https://hunastay.com/.

const STOPWORDS = new Set([
  "the", "and", "for", "are", "can", "how", "what", "who", "when", "where", "why", "you", "your",
  "with", "that", "this", "have", "has", "does", "from", "about", "much", "need", "there", "is",
  "it", "to", "of", "in", "on", "a", "an", "do", "i", "my", "we", "be", "if", "or", "at", "by",
  "as", "was", "will", "would", "should", "could", "any", "some", "get", "there", "their",
  "이", "그", "저", "수", "있다", "있나요", "해요", "되나요",
]);

function tokenize(query) {
  return String(query || "")
    .toLowerCase()
    .split(/[\s,.;:!?'"()[\]{}<>/\\|+_~-]+/)
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

export function searchFaq(faq, query) {
  const raw = String(query || "").trim();
  if (!raw) {
    return {
      query: raw,
      matches: faq.map((f) => ({ id: f.id, question: f.question, answer: f.answer, score: 1 })),
      note: "Empty query — showing all published FAQ entries.",
    };
  }

  const q = raw.toLowerCase();
  const tokens = tokenize(raw);

  const scored = faq.map((item) => {
    const question = item.question.toLowerCase();
    const answer = item.answer.toLowerCase();
    const tags = (item.tags || []).map((t) => t.toLowerCase());
    let score = 0;

    if (question.includes(q)) score += 6;
    if (answer.includes(q)) score += 3;

    for (const t of tokens) {
      if (question.includes(t)) score += 3;
      if (tags.some((tag) => tag.includes(t) || t.includes(tag))) score += 2;
      if (answer.includes(t)) score += 1;
    }
    return { id: item.id, question: item.question, answer: item.answer, score };
  });

  const matches = scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 3);

  return {
    query: raw,
    matches,
    note: matches.length
      ? `Found ${matches.length} matching FAQ entr${matches.length === 1 ? "y" : "ies"} (ranked by keyword relevance).`
      : "No published FAQ matched. Ask the operator via the inquiry form: https://hunastay.com/#inquiry (email shamoos.lee@gmail.com, WhatsApp +82 10-9261-7170).",
    allQuestions: faq.map((f) => f.question),
  };
}
