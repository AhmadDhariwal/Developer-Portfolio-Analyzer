const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function evidenceWriter(t, filename, destination) {
  let fd;
  let temporaryDirectory;
  let output;
  t.after(() => {
    if (fd !== undefined) fs.closeSync(fd);
    if (temporaryDirectory) {
      if (fd !== undefined) fs.unlinkSync(output);
      fs.rmdirSync(temporaryDirectory);
    }
  });

  return (data) => {
    if (fd === undefined) {
      if (destination) {
        const requested = path.resolve(destination);
        if (path.extname(requested).toLowerCase() !== '.json') {
          throw new Error('Choose a new JSON file for verification evidence.');
        }
        const directory = fs.realpathSync(path.dirname(requested));
        const root = fs.realpathSync(path.resolve(__dirname, '../../../..'));
        const relative = path.relative(root, directory);
        const insideRepository =
          !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
        const [app, area] = relative.toLowerCase().split(path.sep);
        if (insideRepository && (!['backend', 'frontend'].includes(app) || area !== 'verification'))
          throw new Error(
            'Repository evidence must be written under backend/verification or frontend/verification.'
          );
        output = path.join(directory, path.basename(requested));
      } else {
        temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'dpa-verification-'));
        output = path.join(temporaryDirectory, filename);
      }
      // Exclusive creation protects historical evidence and pre-existing files or links.
      fd = fs.openSync(output, 'wx', 0o600);
    }
    const bytes = Buffer.from(JSON.stringify(data, null, 2) + '\n');
    fs.ftruncateSync(fd, 0);
    for (let offset = 0; offset < bytes.length; ) {
      offset += fs.writeSync(fd, bytes, offset, bytes.length - offset, offset);
    }
    return output;
  };
}

module.exports = { evidenceWriter };
