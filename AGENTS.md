# Working on agent-kit

- Start each change from the current origin/main in a dedicated Git worktree and topic branch. Keep the main checkout clean.
- Run npm test from the repository root. For plugin changes, include relevant behavior and denial-path tests.
- Push the topic branch and open a pull request against main. Do not push changes directly to main.
- Have independent subagents cross-review the diff, including changes written by other agents. Record findings and fixes in the PR. Ask reviewers to check the updated head after fixes.
- Merge only the reviewed commit after required checks pass and blocking findings are resolved. Respect GitHub branch protections and verify the main build afterward.
