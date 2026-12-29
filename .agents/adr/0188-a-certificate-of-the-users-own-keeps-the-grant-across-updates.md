# 188. A certificate of the user's own keeps the grant across updates, and a failure to sign with it stops the install

2026-12-29, relates to 13, 15, 143

**Context:** the app is signed ad-hoc, so to macOS each changed build is a new app: it asked for Documents, and for removable volumes at the first read there, and the board answered nobody until someone clicked. On 2026-12-29 that took it down twice for one update. Measured the same day in a throwaway keychain: two builds signed with one self-signed certificate that macOS does not trust get the same designated requirement, `security find-identity` lists it only without `-v`, and `codesign` waits without end at the prompt of a locked keychain.

**Decision:** where the keychain holds a certificate named `claude-board-sign`, `install.sh` signs with it, else ad-hoc as before. Its hash joins the rebuild stamp only when it is used, so adding it signs once more and a Mac without it keeps its stamp. With a certificate no step degrades to bare node: a signing that fails or takes over two minutes, a build that fails, a keychain that cannot be read or two certificates of the name stop the install before the plist, the job or the installed app is touched.

**Rejected:** a paid certificate from Apple, about 100 dollars a year for one Mac; falling back to an ad-hoc signature when the certificate cannot be used, which costs the very grant it keeps; picking one of two certificates, which may be the one the grant is not tied to; macOS's Certificate Assistant over the commands in `INSTALL.md`, since its certificates last one year unless told otherwise.

**Consequences:** changed code no longer makes macOS ask again, which was also the alarm: a program running as the user that can use the certificate can change the board's code and keep its access. Accepted by the owner, and told in `SECURITY.md`. The certificate lasts ten years; a new one is one more click. That macOS keeps the permission across an update follows from the unchanged requirement and is not yet seen on a real one.
