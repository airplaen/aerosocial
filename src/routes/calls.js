const express = require("express");
const pool = require("../db");
const { requireAuth } = require("../middleware/auth");
const { isUserOnline } = require("../ws");

const router = express.Router();

// Contact list for the 通話 tab: everyone the requester follows or is
// followed by, with a live "online" flag from the WebSocket registry
// (a user counts as online while they have the app open anywhere).
function contactUser(row) {
  return {
    id: row.id,
    callsign: row.callsign,
    name: row.name,
    hue: row.hue,
    avatarUrl: row.avatar_path ? `/uploads/${row.avatar_path}` : null,
  };
}

// GET /api/calls/contacts
router.get("/contacts", requireAuth, async (req, res) => {
  try {
    const me = req.user.id;
    const result = await pool.query(
      `SELECT * FROM users WHERE is_banned = 0 AND id IN (
         SELECT followee_id FROM follows WHERE follower_id = $1
         UNION
         SELECT follower_id FROM follows WHERE followee_id = $2
       )`,
      [me, me]
    );
    const contacts = result.rows.map((row) => ({
      ...contactUser(row),
      online: isUserOnline(row.id),
    }));
    // Online first, then by name — the people you can actually reach
    // right now belong at the top of a call list.
    contacts.sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name, "ja"));
    res.json({ contacts });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "通話リストの取得に失敗しました。" });
  }
});

module.exports = router;
