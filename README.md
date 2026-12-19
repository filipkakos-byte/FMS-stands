# FMS stands team app

Static page (public/) + one Cloudflare Pages Function (functions/api) + a D1 database.

Deploy once (from this folder, on a computer with Node):
1. npx wrangler login
2. npx wrangler d1 create fms-stands        -> copy database_id into wrangler.toml
3. npx wrangler d1 execute fms-stands --remote --file=schema.sql
4. npx wrangler pages project create fms-stands --production-branch=main
5. npx wrangler pages deploy
6. npx wrangler pages secret put TEAM_KEY --project-name=fms-stands   (the team passcode)
7. npx wrangler pages deploy   (again, so the secret is used)

Opened anywhere without the API (e.g. as a file), the app saves on that device only.

## Accounts
Logins: Filip, Simon, Matúš, each with their own password (change it in the app: Change password).
Roles and permissions are in functions/api/[[path]].js (ACCOUNTS). "edit" or "view" per area; the server enforces them.
Forgot a password: POST /api/admin/reset {"name","password"} with header x-team-key = the TEAM_KEY secret.
Tables (users, sessions, items) are created automatically on first request.

## 3D models

The Designs tab loads `public/m/<name>.mesh`, a compact copy of each `stand_*_on_desk.stl` (about 6x smaller, so phones load fast).
To add or update a model: `python3 tools/stl2mesh.py stand_heart_on_desk.stl public/m/heart.mesh`, then add the design to `SHAPES` in `public/index.html`.
Colours live in `CW` in the same file (Mixed colours have a body colour and an accent for the border or top layer).
