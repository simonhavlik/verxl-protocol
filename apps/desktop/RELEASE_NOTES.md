# No more Keychain prompts on Mac
**macOS stops asking for the Keychain.** The app isn't Apple-signed yet, so macOS treated every new version as a different app and asked again for access to "Verxl Safe Storage". The sign-in now lives in a file in the app's data folder that only your user account can read, and the app no longer touches the Keychain. After this update, open Verxl once so the page can hand over your sign-in; updates after this one install and restart without asking anything.

Windows and Linux are unchanged and keep using the system's own encryption.
