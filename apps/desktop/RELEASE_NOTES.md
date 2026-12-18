# Verxl now updates itself
**Automatic updates.** The app checks for a new version a minute after it starts and every six hours. It downloads the build for your computer, checks it against the release's SHA-256 checksums and installs it once nothing is running through it: no shared answer in progress and no Code turn. Then it restarts. The tray menu shows the version and has Check for updates.

**Your devices on the Share page.** The app now reports its version and why it is or isn't sharing: off, waiting until you're away, a model still being checked, Ollama not running, or an app that needs updating. verxl.com/share shows this for each of your computers and refreshes every few seconds.

**Faster status.** With "Only when I'm away" on, the app notices you leaving or coming back within seconds instead of on the next 20-second check, and a change you make shows up in the market right away.

**Install from the terminal.** `curl -fsSL https://verxl.com/install.sh | bash` on macOS and Linux, `irm https://verxl.com/install.ps1 | iex` in PowerShell on Windows. Both check the SHA-256 before installing.

Copies older than 0.4.2 can't update themselves, so install this version once by hand or with the command above.
