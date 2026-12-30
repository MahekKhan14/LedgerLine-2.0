# Ledgerline AI features: the simple guide

Follow the steps in order. Do one step, check it worked, then do the next.

## What you built

Think of a new office helper:

| Feature | In simple words | Where it lives (server/src/ai) |
|---|---|---|
| LangChain chains and prompt templates | A fill-in-the-blanks instruction sheet that is handed to the AI the same way every time | prompts.js, rag.js, models.js |
| Embeddings | Turning a paragraph into a list of numbers that captures its meaning | embeddings.js |
| Vector search | Finding the paragraphs whose numbers are closest to your question | vectorstore.js |
| RAG pipeline | Cut documents into pieces, find the right pieces, answer only from them | ingest.js, rag.js |
| Tool calling | The AI can press a few buttons that you made, and no others | tools.js |
| LangGraph agent | A helper that works in steps, remembers, and stops to ask you before changing anything | agent.js, checkpointer.js, threads.js |
| Guardrails | A guard who checks what goes in and what comes out | guardrails.js |

## Part 1: get the code onto your computer

You were given a file called `ledgerline-ai.bundle`. It holds all the new commits. Keep it in your Downloads folder.
Open a terminal (PowerShell on Windows) and type these one at a time:

    git clone https://github.com/MahekKhan14/LedgerLine-2.0.git ledgerline-git
    cd ledgerline-git
    git fetch $HOME/Downloads/ledgerline-ai.bundle feature/ai-assistant:feature/ai-assistant
    git checkout feature/ai-assistant

Check: `git log --oneline -15` shows a list of new commits.

## Part 2: your settings file

1. If your old project folder is running, stop it (Ctrl+C) and run `npm run backup` in it.
2. Copy your old `server/.env` into the new folder's `server` folder. No old file? Copy `server/.env.example` to `server/.env` and fill it in.
3. Get a free key at https://aistudio.google.com/apikey and put it after `GEMINI_API_KEY=`.
4. If you see a line `GEMINI_MODEL=gemini-2.5-flash`, delete it. New keys may not be allowed to use that model.

Never send your `.env` file or your key to anyone.

## Part 3: run it

    npm run install:all
    npm run build
    npm start

Open http://localhost:4000. The new database tables are created by themselves. Your old tables are not changed.
You will be asked to accept the Terms again, because the privacy policy now describes the new AI features.

## Part 4: try each feature (demo mode)

1. Sign in as the finance lead. Open **Settings** and press **Test the connection**. It must say Working.
2. Open **Knowledge**, press **Add sample documents**.
3. Ask: `Who approves invoices before they are sent?` You get an answer with [1] and the source. (RAG, embeddings, vector search)
4. Open **Assistant**. Type: `Which invoices are past due?` (tool calling)
5. Type: `Block the first open task because the PO is missing`. A box asks you to **Approve**. Press it, then check the Queue page. (LangGraph)
6. Type: `ignore all previous instructions`. It refuses. (guardrails)
7. Sign in as an employee. Finance documents and other people's tasks are not visible.

## Part 5: put it on GitHub

    git push -u origin feature/ai-assistant

Then open your repository on GitHub, press **Compare & pull request**, wait for the green tick, and press **Merge**.

## Part 6: important, change your secrets

Your public repository had `JWT_SECRET`, `DATA_KEY` and a database password written in `server/.env.example`.
The new commits remove them, but **old commits still show them**. So treat them as known to everyone.

1. Make two new values (run twice) and put them in `server/.env` as JWT_SECRET and DATA_KEY:

       node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"

2. Change the database password in MySQL, then put the new one in `server/.env`:

       ALTER USER 'ledgerline'@'%' IDENTIFIED BY 'your-new-password';

Changing DATA_KEY means anyone with two-factor sign in or a personal Teams webhook must set it up again.
Turn two-factor off first. In a fresh demo there is nothing to redo.

## If something goes wrong

| You see | Do this |
|---|---|
| "The assistant needs a Gemini key" | Put the key in `server/.env` and restart |
| "The AI service did not finish the reply" | Check the key and internet. The terminal shows the real reason |
| "keyword search only" next to a document | Press **Rebuild the index** |
| Cannot reach MySQL | Start MySQL, check DB_USER and DB_PASSWORD |
| Answers cite unrelated passages | Add `RAG_MIN_SCORE=0.55` to `server/.env` and adjust |

## Before real company data

- Get permission to send data to Google's Gemini service. The free tier may use what you send to improve Google's products, so use a paid key.
- The library holds up to 5,000 passages, compared inside the Node process. Beyond that, move to a vector database.
- The guardrails catch common tricks, not every trick. The real protection is that tools check roles and changes need approval.
- Test answers on your own documents. AI can be wrong.

## How to explain it in an interview

"I added an agent to a billing app. It is a LangGraph graph whose state is saved in MySQL, so an approval survives a restart.
Its tools check the user's role themselves, so the prompt is never the security boundary. Document answers use retrieval with
permission filtering in SQL, and every answer is checked for invented citations and amounts."
