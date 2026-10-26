# Team account permission audit

Account: `brycel@frc11096.org`. Check started October 26, 2026.

Opening Apps Script with this account selected reached Google's **Verify it's you** screen, followed by a passkey challenge. Google Cloud Resource Manager also reached **Verify it's you** for the same account. Neither service's actual permission controls had been reached at the time this note was written. This proves a reauthentication requirement, not an organizational denial. No cloud project, Apps Script project, Marketplace release, or account permission has been created or changed during the audit.

After sign-in, check whether Apps Script is accessible, whether a standalone project can be created/edited, whether **Test deployments → Install** is available, and whether the add-on's specific scopes can be authorized. Separately check Google Cloud project creation and project selection, any visible organization policy restrictions, and Marketplace installation controls if the account can view them. Do not infer administrator status from a working Google Cloud console.

Google documents that unpublished Workspace add-ons can be installed from the script project's test deployments. Testers need editor access and must be in the script owner's domain. That supports a small trusted native-add-on test if the account can actually install and authorize it. It does not establish that this organization permits the operation.

If that path is blocked by policy and cannot be approved, a desktop browser extension can insert tracking in Gmail's web compose DOM without requesting Gmail API scopes or Marketplace installation. It still needs browser extension permission and access to the Gmail page, may be blocked by managed-browser policy, and requires maintenance when Gmail's DOM changes. It is not inherently a lower-access option merely because it avoids Google OAuth.

Sources: [Google testing prerequisites](https://developers.google.com/workspace/add-ons/how-tos/testing-workspace-addons), [Workspace installation controls](https://knowledge.workspace.google.com/admin/apps/get-started-as-a-marketplace-app-admin).
