import { WebContainer } from '@webcontainer/api';
import React, { useEffect, useRef, useState } from 'react';

interface PreviewFrameProps {
  files: any[];
  webContainer: WebContainer | undefined;
}

export function PreviewFrame({ files, webContainer }: PreviewFrameProps) {
  const [url, setUrl] = useState("");
  const hasStartedRef = useRef(false);
  const devServerRef = useRef<any>(null);
  const packageJsonHashRef = useRef<string>("");

  // Extract package.json content hash to detect changes
  const getPackageJsonHash = (files: any[]): string => {
    const findPackageJson = (fileList: any[]): string | null => {
      for (const file of fileList) {
        if (file.type === 'file' && file.name === 'package.json') {
          return file.content || '';
        }
        if (file.type === 'folder' && file.children) {
          const found = findPackageJson(file.children);
          if (found) return found;
        }
      }
      return null;
    };
    return findPackageJson(files) || '';
  };

  async function startDevServer() {
    if (!webContainer) return;

    // Listen for when the dev server is ready BEFORE starting it
    webContainer.on('server-ready', (port, url) => {
      console.log('Dev server ready on', port, url);
      setUrl(url);
    });

    // Kill existing dev server if any
    if (devServerRef.current) {
      try {
        devServerRef.current.kill();
      } catch (e) {
        // Ignore errors
      }
    }

    const devServer = await webContainer.spawn('npm', ['run', 'dev']);
    devServerRef.current = devServer;
    devServer.output.pipeTo(new WritableStream({
      write(data) {
        console.log(data);
      }
    }));
  }

  async function installAndStart() {
    if (!webContainer) return;

    // Install dependencies
    const installProcess = await webContainer.spawn('npm', ['install']);

    installProcess.output.pipeTo(new WritableStream({
      write(data) {
        console.log(data);
      }
    }));

    const installExitCode = await installProcess.exit;
    if (installExitCode !== 0) {
      console.error('npm install failed inside WebContainer');
      return;
    }

    await startDevServer();
  }

  useEffect(() => {
    // Start preview when WebContainer is ready
    if (webContainer && !hasStartedRef.current) {
      hasStartedRef.current = true;
      void installAndStart();
    }
  }, [webContainer]);

  useEffect(() => {
    // Re-install dependencies if package.json changes significantly
    if (webContainer && hasStartedRef.current) {
      const currentHash = getPackageJsonHash(files);
      if (currentHash && currentHash !== packageJsonHashRef.current) {
        packageJsonHashRef.current = currentHash;
        console.log('package.json changed, re-installing dependencies...');
        void installAndStart();
      }
    }
  }, [files, webContainer]);
  return (
    <div className="h-full flex items-center justify-center text-gray-400">
      {!url && <div className="text-center">
        <p className="mb-2">Loading...</p>
      </div>}
      {url && <iframe width={"100%"} height={"100%"} src={url} />}
    </div>
  );
}