# AURA’s three-minute Vector demo

Open [Vector](https://vector-codered-26.vercel.app) in two tabs. Leave the first on Architecture. In the second, ask “What breaks if I change charge?” and wait for the generated answer before you begin. The first response can take a minute. Keep slides 3 and 5 ready if the network drops.

## 0:00–0:20  Give the judges a decision

“We need to change how checkout charges a customer. Which parts should we retest? And can a high-risk order reach the payment provider? I’ll answer both using the code.”

## 0:20–0:50  Show the map

In tab one, follow API Routes to Transactions. Point out Risk, Payments and Ledger. Zoom in once. Click Transactions.

“Vector reads these five Python files and draws seven components. Two are outside the Python files, the Stripe API and the SQLite database. Here is the source behind the map.”

## 0:50–1:30  Let a judge choose the risk result

Select Explore workflow for process_transaction. Click line 9 in the source. Choose True. The review exit appears on line 10. Click line 9 again and choose False. The call on line 11 becomes active. Choose Follow to open charge.

“High risk ends in review before a charge. On the other branch the app requests payment. A decline exits before line 14, so only an approval reaches the ledger write.”

This is a static walkthrough. The demo never executes imported code or charges a card.

## 1:30–2:15  Verify the AI

Switch to tab two. Read the question aloud. Show the linked citation for services/transactions.py line 11 and click it. Click the charge call and choose Follow, then Upstream impact.

“The processor calls charge directly. The API route calls the processor. Those are the two places I would retest. We can verify the answer in the source even if the model is wrong.”

## 2:15–2:45  Prove it works on different input

Choose Import, then Load COBOL checkout demo. Point to VALIDATE, POSTPAY and the CUSTOMER copybook. LOOKUP and LEDGER have no matching source files. Export SVG.

“The same viewer can show dependencies in a legacy program. We flag references we cannot resolve.”

## 2:45–3:00  Close

“We started with two questions. We found the two callers to retest and the exact branch that keeps a high-risk transaction away from Stripe. A reviewer can now take the map and check the code.”

## Technical questions

| Judge asks | Answer |
|---|---|
| How do you generate the map? | Lezer parses Python into a syntax tree. Our JavaScript analyzer resolves imports and calls and records source lines. A separate COBOL reader extracts literal CALL and COPY references. Dagre positions the graph and SVG renders it. |
| What does AI do? | TF-IDF helps classify the question. Graph traversal finds related functions. A Vercel Node.js function runs quantized Qwen2.5-0.5B-Instruct with node-llama-cpp to explain the evidence. The model does not generate the graph. |
| What does the UI use? | HTML, CSS and JavaScript built with Vite, with Lucide icons. Playwright tests browser interactions and Node assertions check graph behavior. |
| Does it upload source? | Imported code stays in browser memory by default. Enabling the model sends the question and up to 2,400 characters of evidence to the app server. Leave it off for confidential data. |
| How do you know it works? | All 22 assertions passed on our fixtures. We also tested the deployed app in Edge. We have not measured accuracy on enterprise repositories or time saved by users. |
| What are the limits? | One language per import, up to 250 files and 2 MB. Dynamic calls can be missed. Python has workflow support. COBOL has dependency support. Java and FORTRAN would need new analyzers. |
| Do you use Stripe, FastAPI or SQLite in Vector? | Those appear in the sample code. Vector itself needs no payment account or transaction database. |
