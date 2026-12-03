# Third-party notices

Field Navigator is licensed under the GNU Affero General Public License v3.0 or
later (see LICENSE). It includes the following third-party software, under the
licenses below.

## @noble/curves and @noble/hashes

Bundled into the app (the Android APK, the browser UI and the single-file
executables). Both packages carry the same license:

```
The MIT License (MIT)

Copyright (c) 2022 Paul Miller (https://paulmillr.com)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the “Software”), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.```

## Node.js runtime (single-file executables only)

Each single-file executable is a copy of the Node.js runtime with Field
Navigator's code added. Node.js and the components it bundles (OpenSSL, V8, ICU,
zlib, libuv and others) are covered by the license file shipped next to the
executable as `NODE_LICENSE`, taken from the same Node.js version the executable
was built with.
