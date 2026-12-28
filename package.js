import { packager } from '@electron/packager';
await packager({ dir: '.', name: 'Mixloom', platform: 'win32', arch: 'x64', out: 'dist', overwrite: true, prune: true, asar: false, // ffmpeg.exe must be a real file
  ignore: [/^\/(dist|docs|test|e2e)($|\/)/, /^\/package\.js$/] });
