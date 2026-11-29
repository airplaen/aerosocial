const express = require("express");
const crypto = require("crypto");
const pool = require("../db");
const { requireAuth } = require("../middleware/auth");
const { requireAdmin } = require("../middleware/requireAdmin");

const router = express.Router();

// Update history (更新履歴) shown on the public /changelog.html page.
// Anyone can read it; only admins can add/edit/delete entries (the
// page itself hides the editing UI unless /api/admin/me passes, and
// these routes re-check with requireAdmin regardless).
const TAGS = ["新機能", "改善", "修正", "お知らせ"];
const TITLE_MAX = 120;
const BODY_MAX = 5000;

function serialize(row) {
  return {
    id: row.id,
    date: row.date,
    tag: row.tag,
    title: row.title,
    body: row.body,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function validateEntry(body) {
  const date = String(body?.date || "");
  const tag = String(body?.tag || "お知らせ");
  const title = String(body?.title || "").trim();
  const text = String(body?.body || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: "日付の形式が正しくありません。" };
  if (!TAGS.includes(tag)) return { error: "タグが正しくありません。" };
  if (!title) return { error: "タイトルを入力してください。" };
  if (title.length > TITLE_MAX) return { error: `タイトルは${TITLE_MAX}文字以内にしてください。` };
  if (text.length > BODY_MAX) return { error: `本文は${BODY_MAX}文字以内にしてください。` };
  return { date, tag, title, body: text };
}

// GET /api/changelog — newest first (by entry date, then post time)
router.get("/", async (_req, res) => {
  try {
    const result = await pool.query(
      "SELECT * FROM changelog_entries ORDER BY date DESC, created_at DESC"
    );
    res.json({ entries: result.rows.map(serialize) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "更新履歴の取得に失敗しました。" });
  }
});

// POST /api/changelog (admin)
router.post("/", requireAuth, requireAdmin, async (req, res) => {
  const v = validateEntry(req.body);
  if (v.error) return res.status(400).json({ error: v.error });
  try {
    const id = crypto.randomUUID();
    await pool.query(
      "INSERT INTO changelog_entries (id, date, tag, title, body) VALUES ($1, $2, $3, $4, $5)",
      [id, v.date, v.tag, v.title, v.body]
    );
    const result = await pool.query("SELECT * FROM changelog_entries WHERE id = $1", [id]);
    res.status(201).json({ entry: serialize(result.rows[0]) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "追加に失敗しました。" });
  }
});

// PUT /api/changelog/:id (admin)
router.put("/:id", requireAuth, requireAdmin, async (req, res) => {
  const v = validateEntry(req.body);
  if (v.error) return res.status(400).json({ error: v.error });
  try {
    const existing = await pool.query("SELECT id FROM changelog_entries WHERE id = $1", [req.params.id]);
    if (!existing.rows.length) return res.status(404).json({ error: "更新履歴が見つかりません。" });
    await pool.query(
      `UPDATE changelog_entries
       SET date = $1, tag = $2, title = $3, body = $4,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = $5`,
      [v.date, v.tag, v.title, v.body, req.params.id]
    );
    const result = await pool.query("SELECT * FROM changelog_entries WHERE id = $1", [req.params.id]);
    res.json({ entry: serialize(result.rows[0]) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "更新に失敗しました。" });
  }
});

// DELETE /api/changelog/:id (admin)
router.delete("/:id", requireAuth, requireAdmin, async (req, res) => {
  try {
    const existing = await pool.query("SELECT id FROM changelog_entries WHERE id = $1", [req.params.id]);
    if (!existing.rows.length) return res.status(404).json({ error: "更新履歴が見つかりません。" });
    await pool.query("DELETE FROM changelog_entries WHERE id = $1", [req.params.id]);
    res.status(204).end();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "削除に失敗しました。" });
  }
});

module.exports = router;
