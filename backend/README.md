# Kama backend

Kama uses **Model–View–Controller (MVC)** to organize its FastAPI backend.
Each feature uses the same filename across layers. For example, the health
endpoint has a `health.py` in each of the three folders.

## Where code belongs

| Layer | Responsibility | Example |
| --- | --- | --- |
| Model | Represent domain data and enforce business rules independently of HTTP. | [`Health`](app/models/health.py) holds the service status. |
| View | Define the public JSON response with a Pydantic schema. | [`HealthResponse`](app/views/health.py) exposes the `status` field. |
| Controller | Define routes, handle HTTP input, call the model, and select the response schema. | [`health()`](app/controllers/health.py) handles `GET /health`. |

[`app/main.py`](app/main.py) creates the FastAPI application and registers
the controllers’ routers.

## How a request moves through MVC

For this JSON API, the view is a response schema. FastAPI uses it to validate
and serialize the data returned by the controller.

1. FastAPI matches `GET /health` to the `health()` controller.
2. The controller creates and returns a `Health` model. Its default status is `"ok"`.
3. FastAPI applies the route’s `response_model=HealthResponse` and sends the client
   `{"status":"ok"}`.

This endpoint confirms the API can respond. It does not check a database or
other dependencies.

## Add a feature

For example, to add `GET /items/{item_id}`:

1. Define `Item` and its business rules in `app/models/items.py`.
2. Define `ItemResponse` in `app/views/items.py`. Include only the fields clients should receive.
3. Create an `APIRouter` in `app/controllers/items.py`. Declare the route with
   `response_model=ItemResponse`, look up the item, and return it. Handle HTTP
   errors such as a missing item here.
4. In `app/main.py`, import the router as `items_router` and register it with
   `app.include_router(items_router)`.
5. Open `/docs` and verify the route, response fields, and error behavior.

## Run locally

With uv installed, run the following from the repository root.

```bash
cd backend
uv run fastapi dev
```

Open the [interactive API docs](http://127.0.0.1:8000/docs) or run
`curl http://127.0.0.1:8000/health` in another terminal.

## Database

Run Make commands from the repository root. The async SQLAlchemy engine uses
asyncpg and reads `POSTGRES_PASSWORD` from the environment or the root `.env`.
The default connection is `kama@127.0.0.1:5432/kama`. Override the client
settings with `POSTGRES_USER`, `POSTGRES_HOST`, `POSTGRES_PORT` or `POSTGRES_DB`
when targeting a separate database.

Each user can open one INR account. Entries reference one account,
and transfers reference both the source and destination accounts. Amounts and
balances are integers. Inserting a transfer alone does not change balances
or create entries.

Use `get_session` from [session.py](app/database/session.py) as a FastAPI
dependency. Group related writes in a single `async with session.begin():`
transaction. For an interactive query, run `make db-shell` and try

```sql
SELECT owner, currency, balance FROM accounts ORDER BY owner, currency;
```

### Changing the schema

1. Run `make setup` to bring the local database up to date.
2. Edit the SQLAlchemy models and import any new models in `app/models/__init__.py`
   so Alembic discovers them.
3. Run `make migration msg="describe the change"`. Review both functions in
   the generated file under `migrations/versions/` before applying it.
4. Run `make migrate`, then `make check` to compare the schema with the models.
   Commit the migration alongside the model changes.

Use `make current` and `make history` to inspect revisions. Use `make sql` to
preview the full upgrade SQL. Test `make rollback` only on disposable data.
Rolling back the initial revision drops all four bank tables.

Run `make seed-rich-profiles` to create the rich demo customer profiles. The
script replaces records for its fixed demo usernames, so use it only with a
development database.

## Authentication

Run `make setup` and `make dev` from the repository root. The root `.env`
holds a private `JWT_SECRET` (at least 32 random bytes, hex encoded by Make).
Set `WEB_ORIGIN` to the exact browser origin, including scheme and port, e.g.
`http://localhost:5173`; the auth routes use it for origin validation. Restart
the API after changing settings. Use HTTPS outside localhost. CORS allows all
origins for non-credentialed requests, so cross-origin browser cookie auth is
not available; use a same-origin proxy for the web client or configure explicit
trusted origins with credentialed CORS.

### Login and refresh

1. Send JSON to `POST /auth/register` with `username`, `email` and `password`.
   Usernames accept 3–255 ASCII letters, digits or underscores. Usernames and
   emails are stored lowercase. Passwords must be 8–256 characters.
2. Send `{"identifier":"your_username","password":"your passphrase"}` to
   `POST /auth/login`. The identifier can also be an email. Set
   `X-Client-Type` to `web` or `mobile` on login and refresh.
3. Send `Authorization: Bearer <access_token>` on protected requests.
   Access JWTs expire after 15 minutes. The server checks the session on
   each request. Sessions expire seven days after login.
4. Refresh through `POST /auth/refresh`. Serialize refreshes per session.
   Each successful refresh replaces the previous token. Replaying an old
   token revokes the session, including the latest access token.

| Client | Login response and refresh request |
| --- | --- |
| Web | Keep the access token in memory. Use `credentials: "include"` on login, refresh and logout. The browser sends the HttpOnly cookie automatically. Send no refresh body. |
| Mobile | Store the returned `refresh_token` in platform secure storage. Send it as JSON in `{"refresh_token":"..."}` and replace it after refresh. |

### Protected routes

| Request | Behavior |
| --- | --- |
| `GET /auth/me` | Return the signed-in user's public profile |
| `GET /auth/sessions` | List the user's active sessions |
| `DELETE /auth/sessions/{session_id}` | Revoke one of the user's sessions |
| `POST /auth/logout` | Revoke the current session |
| `POST /auth/logout-all` | Revoke all sessions |
| `PUT /auth/password` | Accept `current_password` and `new_password`, then revoke all sessions |

Use the `Current` dependency from `app/dependencies/auth.py` in new protected
routes. Scope account queries to `current.username`. Never trust a client-supplied
owner as proof of access.

### Testing and deployment

Run `make test` against a migrated development database. The integration test
creates temporary users and removes them at the end. It uses an in-process
HTTPS client and real PostgreSQL.

The simulator limits password operations to 15 per minute per IP per process.
Use a shared limiter before scaling to multiple workers. Configure logging to
retain auth events and plan cleanup of expired sessions and their token digests.

## Continuous integration

[Backend CI](../.github/workflows/backend-ci.yml) runs on pull requests and
pushes to main that change the backend, workflow or shared setup files.
It can also be started manually from GitHub Actions.

- **Build** installs locked runtime dependencies, builds the application wheel,
  checks its dependencies and loads the installed FastAPI app in isolated mode.
- **Test** starts a fresh PostgreSQL 18.4 service, applies migrations, checks
  for schema drift and runs pytest. The service uses disposable CI credentials.

To build locally run `uv build --wheel` from `backend/`. To run the database
checks from the repository root use `make setup && make check && make test`
against a development database.

## Core banking

Run `make migrate` from the root before using [Phase 1](../instrustion/phase-1-core-banking.md).
The API uses integer paise, fixes currency to INR and requires an authenticated
session. The shared [posting service](app/services/banking.py) locks accounts,
writes the ledger and saves the retry result in the same transaction.
`SIMULATOR_DEPOSIT_LIMIT` defaults to 1,000,000 paise per deposit.

The migration preserves old balances. Preexisting entries are marked
`legacy` with unknown balance snapshots and no inferred transfer links.
Non-INR accounts remain outside the banking API. Rolling back removes
the new metadata, audit events and retry records. Use a disposable database
for rollback testing.

Run `make test` against a migrated development database. The
[banking tests](tests/test_banking.py) create isolated users and clean up
their records, including entries, transfers, sessions and audit events.

## Everyday banking

Run `make migrate` before starting the API. See the
[Phase 2 client guide](../instrustion/phase-2-everyday-banking.md) for
profiles, saved recipients, the dashboard, in-app alerts and statements.

Avatar uploads use Pillow. PDF generation uses ReportLab. PostgreSQL stores
private avatar and statement bytes. Statement generation accepts up to
5,000 entries per report. No background worker or external file store is
required. Alerts are recorded in the same transaction as their ledger entry.

Run `make test` for the full suite. The [Phase 2 tests](tests/test_everyday.py)
use real PostgreSQL, parse both export formats and verify ownership and retry
behavior. Rolling back revision `3c866adcaf26` removes all Phase 2 records,
including profile changes and stored files. Test rollback on disposable data.

## Income Graph & Ask Kama assistant

Run `make migrate` before starting the API (`alembic upgrade head` applies
revisions `8b41f7e2d901`, `a3c9e1d4b208`, and `5ead76470167`).

- **Income Graph**: Models, views, and routes live in `app/models/income.py`,
  `app/views/income.py`, and `app/controllers/income.py`, backed by reconciliation,
  `Asia/Kolkata` monthly calculations, and circular-flow detection. Client imports
  are restricted to `bank_sms` and `gpay_notification`. Opening the Income
  Graph or asking an income question refreshes the signed-in user's
  `bank_simulator` evidence from the Kama ledger. Tagged payouts and
  settlements contribute to earnings, while ordinary deposits remain cash
  movement. Ask Kama reports when the available records cannot establish earnings.
- **Ask Kama & FinMemory**: Models, views, and routes live in `app/models/assistant.py`,
  `app/views/assistant.py`, and `app/controllers/assistant.py`, backed by modular
  services under `app/services/assistant/` (`orchestrator.py`, `router.py`,
  `provider.py`, `tools.py`, `loan_math.py`, `periods.py`, `validation.py`,
  `formatting.py`) and persisted turn reservations / conversation state.

### Assistant environment variables

- Set `NVIDIA_API_KEY` in the server environment or the ignored root `.env` to enable Ask Kama's NVIDIA NIM integration. Restart the backend after changing it.
- `NVIDIA_MODEL` defaults to `nvidia/nemotron-3-ultra-550b-a55b`.
- `NVIDIA_TIMEOUT_SECONDS` sets the total model loop deadline and defaults to 25 seconds.

NVIDIA calls originate from FastAPI. When the key is unset, Ask Kama uses
the available local tools. With NVIDIA configured, provider errors surface on the failed
chat turn. Credit and rate limits return HTTP 429, while timeouts return HTTP 504.

### Demo & test commands

```powershell
cd backend
uv run --locked alembic upgrade head
uv run --locked alembic check
uv run --locked python -m pytest tests/test_assistant.py tests/test_income.py tests/test_income_unit.py -v
```
