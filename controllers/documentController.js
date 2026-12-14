const supabase = require('../utils/supabase');
const { splitIntoDisplayParagraphs } = require('../services/fileService');
const { computeOverallScore } = require('../utils/overallScore');

function buildShortIntroduction(doc) {
  const text = String(doc.extracted_text || '').trim();
  const abstract = String(doc.abstract || '').trim();

  function cleanExcerpt(value) {
    return String(value || '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/[^\S\n]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/\b(?:chapter|table of contents|list of tables|list of figures)\b\s*[ivxlcdm\d]*\s*\d*\s*$/i, '')
      .replace(/\s+\d{1,3}\s*$/, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function completeExcerpt(value, limit) {
    const cleaned = cleanExcerpt(value);
    if (!cleaned) return '';
    if (cleaned.length <= limit) return cleaned;

    const excerpt = cleaned.slice(0, limit + 1);
    const sentenceMatches = [...excerpt.matchAll(/[.!?](?=\s|$)/g)];
    const sentenceEnd = sentenceMatches
      .map(match => match.index + 1)
      .filter(index => index >= 350)
      .pop();

    if (sentenceEnd) return cleaned.slice(0, sentenceEnd).trim();
    const lastSpace = excerpt.lastIndexOf(' ');
    return `${excerpt.slice(0, lastSpace > 300 ? lastSpace : limit).trim()}...`;
  }

  if (text) {
    const chapterMatch = text.match(/(?:\n|^)\s*(?:chapter\s*(?:i|1|one)(?:\b|[\s:.:-])|[ivxlcdm]+\s*[\r\n]+(?:\d+\s*)?introduction\b)/i);

    if (chapterMatch) {
      const start = chapterMatch.index + chapterMatch[0].length;
      const remainder = text.slice(start);
      const nextChapter = remainder.search(/\n\s*(?:chapter\s*(?:ii|iii|iv|v|[2-9]\b)|chapter\s+\d+(?!\b0\b))/i);
      const chapterText = nextChapter >= 0 ? remainder.slice(0, nextChapter) : remainder;

      const paragraphs = chapterText
        .split(/\n{2,}/)
        .map(part => part.replace(/\n/g, ' ').replace(/\s+/g, ' ').trim())
        .filter(part => {
          const words = part.match(/\b[\w'-]+\b/g) || [];
          if (words.length < 35) return false;
          if (/^(?:chapter|table of contents|list of|references|appendix)\b/i.test(part)) return false;
          if (/sulu state university|capitol site|bangkal|patikul/i.test(part)) return false;
          if (/^(\d+\s*)?[ivxlcdm]+\s*$/i.test(part)) return false;
          return true;
        });

      if (paragraphs.length > 0) {
        const introduction = paragraphs.slice(0, 4).join(' ');
        if (introduction.length >= 200) {
          return completeExcerpt(introduction, 1500);
        }
      }
    }

    const introductionMatch = text.match(/(?:\n|^)\s*(?:introduction|1\.?\s+introduction)\s*(?::|\n|-)?/i);
    if (introductionMatch) {
      const start = introductionMatch.index + introductionMatch[0].length;
      const remainder = text.slice(start);
      const nextSection = remainder.search(/\n\s*(?:chapter\s+(?:ii|iii|iv|v|\d+)|[1-9]\.?[0-9]*\s+(?:methodology|conceptual framework|statement of the problem|review of related literature)|(?:methodology|conceptual framework|statement of the problem)\b)/i);
      const sectionText = nextSection >= 0 ? remainder.slice(0, nextSection) : remainder;
      const paragraphs = sectionText
        .split(/\n{2,}/)
        .map(part => part.replace(/\n/g, ' ').replace(/\s+/g, ' ').trim())
        .filter(part => (part.match(/\b[\w'-]+\b/g) || []).length >= 35);

      if (paragraphs.length > 0) {
        return completeExcerpt(paragraphs.slice(0, 4).join(' '), 1500);
      }
    }
  }

  if (abstract) return completeExcerpt(abstract, 1500);
  if (!text) return '';

  const fallbackParagraphs = text
    .split(/\n{2,}/)
    .map(part => part.replace(/\n/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(part => {
      const words = part.match(/\b[\w'-]+\b/g) || [];
      if (words.length < 35) return false;
      if (/sulu state university|capitol site|bangkal|patikul/i.test(part)) return false;
      if (/^(?:chapter|table of contents|list of|references|appendix)\b/i.test(part)) return false;
      return true;
    });

  return completeExcerpt(fallbackParagraphs.slice(0, 3).join(' '), 1500);
}

/**
 * GET /api/documents
 * Returns all documents, optionally filtered by title query.
 */
async function listDocuments(req, res) {
  try {
    const { search, mine, approved } = req.query;
    let query = supabase
      .from('documents')
      .select('id, title, original_filename, created_at, user_id, thumbnail_url, authors, course, year, abstract, extracted_text')
      .order('created_at', { ascending: false });

    if (search && search.trim()) {
      query = query.ilike('title', `%${search.trim()}%`);
    }

    // If mine=true and user is authenticated, filter by user
    if (mine === 'true' && req.user) {
      query = query.eq('user_id', req.user.id);
    }

    const { data, error } = await query;
    if (error) throw new Error(error.message);

    // Fetch similarity scores and user names
    const docIds = (data || []).map(d => d.id);
    const userIds = [...new Set((data || []).map(d => d.user_id).filter(Boolean))];

    let scoresMap = {};
    let usersMap = {};

    if (docIds.length > 0) {
      const [{ data: results }, { data: paraCounts }] = await Promise.all([
        supabase
          .from('plagiarism_results')
          .select('document_id, similarity_score, source, matched_paragraph')
          .in('document_id', docIds),
        supabase
          .from('paragraphs')
          .select('document_id')
          .in('document_id', docIds)
      ]);

      // Count paragraphs per document (used by the shared scoring formula)
      const paragraphCountMap = {};
      for (const p of (paraCounts || [])) {
        paragraphCountMap[p.document_id] = (paragraphCountMap[p.document_id] || 0) + 1;
      }

      // Group results per document, then apply the same formula used everywhere else
      const resultsByDoc = {};
      for (const r of (results || [])) {
        if (!resultsByDoc[r.document_id]) resultsByDoc[r.document_id] = [];
        resultsByDoc[r.document_id].push(r);
      }
      for (const docId of Object.keys(resultsByDoc)) {
        scoresMap[docId] = computeOverallScore(resultsByDoc[docId], paragraphCountMap[docId] || 0);
      }
    }

    if (userIds.length > 0) {
      const { data: users } = await supabase
        .from('users')
        .select('id, full_name')
        .in('id', userIds);

      if (users) {
        for (const u of users) {
          usersMap[u.id] = u.full_name;
        }
      }
    }

    let documents = (data || []).map(d => ({
      id: d.id,
      title: d.title,
      original_filename: d.original_filename,
      created_at: d.created_at,
      user_id: d.user_id,
      thumbnail_url: d.thumbnail_url,
      authors: d.authors,
      course: d.course,
      year: d.year,
      abstract: d.abstract,
      short_intro: buildShortIntroduction(d),
      uploaded_by: usersMap[d.user_id] || 'Unknown',
      similarity_score: scoresMap[d.id] || 0
    }));

    // For public client view: only show documents with < 20% similarity
    if (approved === 'true') {
      documents = documents.filter(d => d.similarity_score < 20);
    }

    return res.json({ documents });
  } catch (err) {
    console.error('List documents error:', err);
    return res.status(500).json({ error: err.message });
  }
}

/**
 * GET /api/documents/:id
 * Returns a single document with its paragraphs.
 * Guests (no auth) get limited data — no full text, no paragraphs.
 */
async function getDocument(req, res) {
  try {
    const { id } = req.params;
    const isAuthenticated = !!req.user;

    const { data: doc, error: docError } = await supabase
      .from('documents')
      .select('id, title, original_filename, extracted_text, created_at, authors, course, year, abstract, user_id')
      .eq('id', id)
      .single();

    if (docError || !doc) {
      return res.status(404).json({ error: 'Document not found' });
    }

    // Fetch uploader name
    let uploaderName = 'Unknown';
    if (doc.user_id) {
      const { data: user } = await supabase
        .from('users')
        .select('full_name')
        .eq('id', doc.user_id)
        .single();
      if (user) uploaderName = user.full_name;
    }

    // Fetch similarity score using the same formula the report page uses,
    // so a document doesn't show one percentage on its card and another
    // once you open its full report.
    const [{ data: simResults }, { count: paragraphCount }] = await Promise.all([
      supabase
        .from('plagiarism_results')
        .select('similarity_score, source, matched_paragraph')
        .eq('document_id', id),
      supabase
        .from('paragraphs')
        .select('id', { count: 'exact', head: true })
        .eq('document_id', id)
    ]);

    const similarityScore = computeOverallScore(simResults || [], paragraphCount || 0);

    // Only the document OWNER or ADMIN sees full analysis
    const isAdmin = isAuthenticated && req.user.role === 'admin';
    const isOwner = isAuthenticated && req.user.id === doc.user_id;

    if (!isOwner && !isAdmin) {
      const limitedDoc = {
        id: doc.id,
        title: doc.title,
        original_filename: doc.original_filename,
        created_at: doc.created_at,
        authors: doc.authors,
        course: doc.course,
        year: doc.year,
        abstract: doc.abstract,
        short_intro: buildShortIntroduction(doc),
        uploaded_by: uploaderName,
        similarity_score: similarityScore
      };
      return res.json({
        document: limitedDoc,
        paragraphs: [],
        guest: !isAuthenticated,
        restricted: isAuthenticated   // logged in but not owner
      });
    }

    // Owner — full data
    doc.uploaded_by = uploaderName;
    doc.similarity_score = similarityScore;
    doc.short_intro = buildShortIntroduction(doc);

    const { data: paragraphs, error: paraError } = await supabase
      .from('paragraphs')
      .select('id, paragraph_text, paragraph_index')
      .eq('document_id', id)
      .order('paragraph_index', { ascending: true });

    if (paraError) console.error('Paragraph fetch error:', paraError.message);

    return res.json({
      document: doc,
      paragraphs: paragraphs || [],
      display_paragraphs: splitIntoDisplayParagraphs(doc.extracted_text || '')
    });
  } catch (err) {
    console.error('Get document error:', err);
    return res.status(500).json({ error: err.message });
  }
}

module.exports = { listDocuments, getDocument };
