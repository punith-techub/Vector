# Vector · CodeRED 2026 / Unisys PS 02

Vector helps a maintainer answer a practical question before changing a codebase. Which paths could this change affect, and where can I verify that in source?

## 90-second judging demo

1. Start on Architecture. Follow API Routes to Transactions. Two paths lead to ledger.db. The risk service reads today's total and the ledger service records an approved charge.
2. Click Transactions, then explore process_transaction. Step through the first condition. Choose False for a positive amount. Choose True at the high-risk check to see the review return. The later charge and insert never run on that path.
3. Click line 11 in the source and follow charge into payments.py. Inspect the Stripe request. Use Upstream impact to find the transaction processor and API route.
4. Ask “What breaks if I change charge?” and open a cited source location. Ask “How does data flow from API to database?” and highlight both database paths.
5. Export SVG. Import a small Python folder to prove that the diagrams are generated. Open Import to restore ledger-core.

The demo code is an illustrative fixture. It needs no database or API credentials. Do not run it as a payment service.


## Build and test

Use Node 24 or newer. Run npm ci, npm test and npm run build. For local browser verification run node check.mjs with Microsoft Edge installed. npm run dev serves the UI with graph-only answers. To test model inference on the deployed site run node check.mjs https://vector-codered-26.vercel.app.

Deploy the generated dist directory as a Vercel project. The build copies server/package.json and server/vercel.json into dist alongside the standalone API handler. Link dist to the existing project before deploying. Keep the Linux CPU runtime dependencies in the server package separate from frontend dependencies.

## Design

- analysis.mjs parses Python with Lezer. cobol.js maps programs, literal CALL and COPY statements to the same graph. graph.js renders Dagre layouts and SVG. main.js handles source links, filters and branch navigation.
- assistant.js identifies the query intent and traverses the full graph. evidence.js ranks relevant files and constructs numbered excerpts. Ask Vector displays local findings immediately. If enabled, api/ask.js runs quantized Qwen2.5-0.5B-Instruct through node-llama-cpp on CPU. No paid inference account or API key is used. The server downloads public model weights on cold start. It keeps one model in memory per warm instance and accepts one generation at a time. A busy instance or timeout leaves the graph answer available.
- Imported files stay in browser memory unless you enable the model. Enabling it sends the question and up to 2,400 characters of source and dependency evidence to the app server. A basic keyword filter cannot guarantee redaction. Do not enable it for confidential code. The built-in synthetic examples enable it by default.
- Treat generated text as a suggestion. Check the cited source and the deterministic graph results. See AUDIT.md for the rubric, limitations and judge questions. Demo payment code is illustrative and must not be used for real transactions.
