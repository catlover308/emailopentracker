# Team account permission audit

Account: `brycel@frc11096.org`. Checked October 26, 2026, after the account holder completed Google reauthentication.

Apps Script is accessible with the account identity visibly confirmed. The account successfully created a standalone project, renamed it **11096 Outreach**, and saved the repository's `addon/Code.gs` and its add-on manifest. Script project: [11096 Outreach](https://script.google.com/home/projects/1OVZNJtsqbyHuFYf8Qptlb-5Z4wuuioxOHRryqB9Ky6EfCIuqqr9_5wGb/edit).

**Deploy → Test deployments** recognizes the manifest as a **Google Workspace Add-on**, lists **Gmail** as its application, and shows an enabled **Install** button. Installation and the specific scopes have not yet been authorized: the account holder was asked to approve that account-access expansion. This is not evidence of an organization block. The manifest includes Google's interactive compose scope, which can manage drafts and send during add-on interaction, even though this code only inserts content and contains no send operation. It has no standalone `gmail.send` or mailbox-wide read scope.

Google Cloud Resource Manager also opens under the same verified team account. It shows the `hackclub.com` organization and existing projects. The **New Project** form is accessible, shows 10 projects remaining in quota, and offers an enabled Create button with `hackclub.com` as the selected organization. No standard Cloud project was submitted or created. Form availability and quota are evidence of UI access, not proof that every organization policy check on project creation will pass. The Apps Script project currently uses its automatically managed default Cloud project.

Selecting `brycel@frc11096.org` at `admin.google.com` returns the **Sign in with an administrator account** chooser rather than the Admin console. This account does not currently obtain Workspace administrator-console access. Marketplace distribution policies and actual organization-level Cloud IAM roles remain unverified. No existing project, domain policy, mail routing, sharing permission, or billing setting was changed. No other user was added to the script. The only new remote resource is the private standalone Apps Script project.

Recommended next step: continue with the native unpublished Gmail add-on for the owner, subject to successful installation and scope authorization. There is currently no observed permission denial that justifies switching to a browser extension. A standard Cloud project and Marketplace setup can be considered later if broad distribution is needed.

Google documents that unpublished Workspace add-ons can be installed from the script project's test deployments. Testers need editor access and must be in the script owner's domain. That supports a small trusted native-add-on test if the account can actually install and authorize it. It does not establish that this organization permits the operation.

If that path is blocked by policy and cannot be approved, a desktop browser extension can insert tracking in Gmail's web compose DOM without requesting Gmail API scopes or Marketplace installation. It still needs browser extension permission and access to the Gmail page, may be blocked by managed-browser policy, and requires maintenance when Gmail's DOM changes. It is not inherently a lower-access option merely because it avoids Google OAuth.

Sources: [Google testing prerequisites](https://developers.google.com/workspace/add-ons/how-tos/testing-workspace-addons), [Workspace installation controls](https://knowledge.workspace.google.com/admin/apps/get-started-as-a-marketplace-app-admin).
