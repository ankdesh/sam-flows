# Authoring and delivery

Build two dsh profiles for v1. Use `workflow-author` for interactive drafting in the built-in Web chat. Use `workflow-runner` for operator commands and executor dispatch. The [architecture and YAML](01-architecture-and-yaml.md) and [execution contract](02-events-and-execution.md) apply to both profiles.

## Profile setup

- Use a product manifest and startup-owned Cordis patches. Build the first candidate from the `ankdesh-dsh-sync` checkout at commit `ddab9f2589912c0e309a38a3cdd56a9ec6a49bea`.
- Verify the selected package archives and lockfile in a clean Linux x64 glibc consumer install with Node 24.9 or newer. Verify that both profiles start from the installed packages before adopting the candidate. See `examples/flow-package-smoke/README.md` in the fork checkout. [Harness architecture and profiles](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md)

## Chat to accepted artifact

1. Bind the conversation to one workspace. Give the assistant typed tools to list and inspect executors, validate YAML, stage workflow and executor drafts, and read draft status. [Harness tool registry](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/tools/README.md)
2. Stage a candidate and return a draft ID, digest, and diagnostics. A workflow draft contains YAML. An executor draft contains its manifest, implementation, and fixture tests. Use diagnostics to revise the draft.
3. The operator accepts the exact draft by ID, expected digest, and workspace revision. A workflow acceptance saves the validated YAML and returns its identity. An executor acceptance saves reviewed source for build and test.
4. Build and test the accepted executor. Activate the verified package through the runner profile on restart. Confirm registration at the exact executor ID and version before scheduling any operation that uses it.

### Operator commands

| Command | Purpose |
|---|---|
| `validate` | Check a YAML document against its kind and the available executor contracts. |
| `resolve` | Bind template hyperparameters, call selected resolvers, and save resolved YAML. |
| `run` | Admit a resolved YAML document and dispatch its operations in order. |
| `status`, `events` | Inspect run state, operation attempts, and committed outcomes. |
| `resume`, `retry` | Continue queued work or acknowledge a retry when the active executor supports it. |
| `cancel`, `abandon` | Request a stop or close an interrupted run that needs a decision. |
| `accept-draft` | Save the exact reviewed workflow or executor draft for the bound workspace. |

## Build sequence and acceptance

| Work package | Deliverable and acceptance check |
|---|---|
| 1. Contracts and fixtures | Publish schemas, a `saf-wfs`-inspired template and resolved pair, and expected diagnostics. Verify that both documents use `info` and `workflow`. Test mixed forms, missing hyperparameters, unknown executor versions, invalid and forward links, and legacy YAML diagnostics. Round-trip the resolved document and verify its digest. |
| 2. Portable core | Run the reference workflow with an in-memory event adapter and fake executors. Verify that reordering independent operations changes execution order. Prove that resolution calls only resolvers, each executor sees literal hyperparameters, and the second operation in the example waits for the first committed output. Verify that malformed output stops advancement. |
| 3. Durable Cordis runner | Add the local run store, Cordis adapter, two sample plugins, and operator commands. Stop the process before dispatch claim, after claim, and after result commit. Verify that recovery distinguishes the three cases and preserves committed results. Test duplicate and stale events, timeouts, cancellation, and a missing pinned executor. |
| 4. Chat authoring | With a scripted model, draft and revise a workflow and an executor. Accept the drafts by digest. Build and test the approved executor, activate it, then run the saved workflow. Verify rejection of stale drafts and drafts from another workspace. |
| 5. Release | Install the pinned package set in a clean consumer directory. Run the synthetic log example without model credentials. Use a scripted provider to test an AI resolver and an AI executor independently. Run a live-provider smoke test when credentials are available. Document normal use, expected output, and recovery. |

V1 is ready when a user can draft and accept a workflow in dsh chat, resolve it to inspectable YAML, run it through two Cordis executor plugins, and recover an interruption without repeating a committed operation.

## Later workflow editor

Add a dsh Web client module with an ordered operation list, schema-based hyperparameter fields, and data links to earlier outputs. Reuse the authoring service for the catalog, validation, and draft actions. Show which values resolve before execution and which input data arrives during a run. [Harness browser client modules](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/modules/README.md)
