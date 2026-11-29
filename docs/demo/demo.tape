Output docs/assets/demo.gif

Set Shell "powershell"
Set FontSize 20
Set Width 1100
Set Height 340
Set Padding 24
Set Theme "Catppuccin Mocha"
Set TypingSpeed 45ms

Hide
Type "function prompt { '$ ' }" Enter
Type "cd C:\dev\chapaa" Enter
Type "$env:PORT='8080'; $env:JARIBIO_CALLBACK_DELAY_MS='1000'" Enter
Type "Start-Process node -ArgumentList 'dist/index.js' -WindowStyle Hidden" Enter
Sleep 3s
Type "clear" Enter
Show

Type "# jaribio is running on :8080. Point your Daraja base URL at it." Enter
Sleep 1500ms
Type "node docs/demo/stk.mjs 254700000000   # any number: success" Enter
Sleep 3500ms
Type "node docs/demo/stk.mjs 254700000001   # magic number: customer cancels" Enter
Sleep 3500ms
Type "node docs/demo/stk.mjs 254700000002   # magic number: insufficient funds" Enter
Sleep 4s
