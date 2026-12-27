# Connect an assistant to your site

You can connect Claude, ChatGPT, or another assistant that supports MCP to your ContextHub Cloud site. The assistant reads your content, prepares drafts, and publishes if you allow it. It is available on every plan.

```text
https://mcp.ctxhub.net/mcp
```

Only the site's `owner` can make the connection. We suggest starting with a test site or with **Read only**.

## Claude

1. On the [Connectors](https://claude.ai/customize/connectors) page, choose **Add**, then **Add custom connector**.
2. Paste the address above and continue. The sign-in method should show OAuth; you do not need to enter anything else.
3. Add the connector and select **Connect**.
4. In a chat, turn the connector on under **Connectors** in the **+** menu.

On Team and Enterprise plans an organization owner adds the connector first, then each person connects with their own account. See the [Claude help page](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) for the current steps.

For Claude Code:

```bash
claude mcp add --transport http ctxhub https://mcp.ctxhub.net/mcp
```

Then type `/mcp` in Claude Code and sign in to `ctxhub`.

## ChatGPT

1. On the web, open [Plugins](https://chatgpt.com/plugins) and choose **Add custom MCP server** from the plus button.
2. Enter a name, put the address above in **Server URL**, and select **OAuth** for authentication.
3. Read and accept the warning, then create it.
4. In a chat, type `@` and select the connection you added.

Whether ChatGPT may write drafts through a custom server depends on your ChatGPT plan; some plans only read. See the [ChatGPT help page](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) for the current state.

## The consent page

The ContextHub panel opens while you connect. Sign in if needed, choose the site, and decide what the assistant may do:

| Option | What can the assistant do? |
| --- | --- |
| Read only | See content, categories, tags, media, collections, menus, and form definitions |
| Read and prepare drafts | Also create and edit content drafts; it cannot change anything that is published |
| Read, write and publish | Also publish, and change published content |

Drafts is the default. The connection is only for the site named on the button; connect again for another site. The assistant cannot delete content, upload files, or see form responses.

Approve only if you just started the connection yourself. Check the application's name and the address that access is sent to.

## Try it

- "List my five latest posts."
- "Prepare a blog post draft from these notes: ..."
- "Shorten the title of the draft and add a summary."

Drafts appear under **Contents** in the panel. Read them before you publish; assistants can make mistakes.

## End the connection

A connection lasts 90 days, then you connect again. To end it earlier, go to **Tenant Settings → API Token Management** and delete the token whose name starts with "Asistan". Removing the connection only in the assistant application does not delete this token.

## Quota and data

- The assistant's requests count towards your monthly API quota. See [Quotas](./quotas.md).
- Content that the assistant reads is sent to the assistant service you use and is subject to its terms.

## Troubleshooting

| Situation | What to do |
| --- | --- |
| "Only the owner of the site can connect an assistant" | Choose a site you own, or ask the site's owner to connect |
| The request has expired | The consent page is valid for 10 minutes; start again from the assistant |
| The assistant cannot write or publish | End the connection and connect again with the option you need |
| The assistant asks you to sign in again | The token was deleted or 90 days have passed; connect again |

If you are building your own application, see [AI assistants and MCP](./ai-mcp.md).
