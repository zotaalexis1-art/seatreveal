CREATE TABLE IF NOT EXISTS seatreveal_studio_guest_uses (
    guest_id TEXT PRIMARY KEY NOT NULL,
    uses INTEGER NOT NULL CHECK (uses BETWEEN 1 AND 3)
);
