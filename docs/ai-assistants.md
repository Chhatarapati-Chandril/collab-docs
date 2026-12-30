# Repository assistants

Two repository-scoped [GitHub Copilot custom agent profiles](https://docs.github.com/en/copilot/concepts/customizations/custom-agents) are available after the profiles are merged to the default branch. Both require manual selection; they are not scheduled workflows and do not run automatically.

| Profile | Scope | Tools |
| --- | --- | --- |
| [QA Reviewer](../.github/agents/qa-reviewer.agent.md) | Read-only review of ordinary behavior, test coverage and maintainability | Read, search |
| [Documentation Maintainer](../.github/agents/documentation-maintainer.agent.md) | Reviewable Markdown documentation changes | Read, search, edit |

From GitHub's Agents tab or a supported Copilot client, select a profile and give it one narrow task, such as reviewing a specified UI change for ordinary regressions or updating a setup guide to match the current package scripts. Review its output yourself; required CI and human review still apply.

Creating these files does not buy a subscription, run agents, enable third-party models, create scheduled workflows, or authorize access to production credentials. Running an agent uses your applicable Copilot plan and included AI credits. Check your [plan and usage](https://docs.github.com/en/copilot/get-started/plans) before use. Keep usage within the existing free allowance and do not enable paid overages just to use a profile.

Do not add production secrets or personal information to agent instructions. Do not allow agents to deploy, merge, operate production accounts, or perform active security testing.
