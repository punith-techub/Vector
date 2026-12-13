# CodeRED PS 02 review

The weights below come from the supplied Unisys brief. These are acceptance checks, not predicted scores.

| Judging criterion | Demonstration | Boundary |
|---|---|---|
| Visualization innovation and UX · 30% | Switch between four views, group folders, navigate with minimap and zoom, filter by type, highlight impact | Large views are paginated. SVG includes the current page and filters. |
| Code and dependency accuracy · 25% | Parse Python with Lezer, follow aliased imports, inspect resolved calls and SQL sites, distinguish unresolved COBOL references | Static name resolution misses dynamic dispatch. Database paths show reachability, not proven field lineage. |
| Interactive navigation and workflows · 20% | Select a node, click a source line, enter a function, choose conditional edges, follow a call into another component | The stepper follows user-selected paths. It does not execute uploaded code. |
| AI-assisted understanding · 15% | Ask about a workflow, upstream callers, database paths and the COBOL example. Verify generated text against linked analysis | A compact self-hosted model can be wrong. Verify the source before acting. |
| Scalability and extensibility · 10% | Two language frontends share graph rendering. Large projects automatically group by directory. Search covers the complete index. | One language per import, 250 files and 2 MB. Java and FORTRAN are extension targets. |

## Required features

1. **Automatic visualization.** Import Python to generate module, import, function and statement graphs.
2. **Drill-down.** Open Transactions, choose process_transaction and select line 11.
3. **Dependencies.** Follow charge to the external API or inspect callers and downstream paths. Local imports appear in Dependencies.
4. **Workflow.** Step through invalid amount, review, declined and paid exits. Transform and Call distinguish assignments from component calls. Loops and elif have explicit edges.
5. **Understanding.** Ask the four questions below. Each answer can be checked against matching source or a graph selection.
6. **Bidirectional navigation.** Clicking a source line selects its statement when mapped. Other lines use the enclosing function or module.
7. **Simplification.** Toggle folder grouping, choose a folder to see files, filter node types, or inspect a function at statement level.
8. **Languages.** Python is the complete demo. Import the COBOL demo to inspect literal CALL and COPY references. Dynamic calls and COBOL control flow are outside this adapter.
9. **Export.** Export SVG produces a standalone vector rendering of the displayed graph.

## Judge prompts and expected evidence

- “Show the complete customer transaction workflow.” Start at create_transaction. Verify amount conversion, risk, payment and conditional ledger write.
- “What breaks if I change charge?” Inspect process_transaction and its upstream API caller. Impact means potential exposure.
- “How does data flow from API to database?” Inspect the SELECT in daily_total and INSERT in save_transaction. Only an approved payment reaches the insert.
- Import the COBOL sample and ask “What are the dependencies of CHECKOUT?” Verify VALIDATE and POSTPAY calls, the CUSTOMER copybook and unresolved LOOKUP and LEDGER dependencies.

## Extension contract

A frontend emits modules, functions, systems, imports, call edges, a source index and optional workflow builder. Keep IDs unique, locations one-based, and preserve unresolved references. Java needs package and overload resolution plus method dispatch. FORTRAN needs case-insensitive USE, CALL, subroutine and program resolution. Add fixtures for each language before exposing the importer.
