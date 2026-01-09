import React, { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { StepsList } from '../components/StepsList';
import { FileExplorer } from '../components/FileExplorer';
import { TabView } from '../components/TabView';
import { CodeEditor } from '../components/CodeEditor';
import { PreviewFrame } from '../components/PreviewFrame';
import { Step, FileItem, StepType } from '../types';
import axios from 'axios';
import { BACKEND_URL } from '../config';
import { parseXml } from '../steps';
import { useWebContainer } from '../hooks/useWebContainer';
import { FileNode } from '@webcontainer/api';
import { Loader } from '../components/Loader';

const MOCK_FILE_CONTENT = `// This is a sample file content
import React from 'react';

function Component() {
  return <div>Hello World</div>;
}

export default Component;`;

export function Builder() {
  const location = useLocation();
  const { prompt } = location.state as { prompt: string };
  const [userPrompt, setPrompt] = useState("");
  const [llmMessages, setLlmMessages] = useState<{role: "user" | "assistant", content: string;}[]>([]);
  const [loading, setLoading] = useState(false);
  const [templateSet, setTemplateSet] = useState(false);
  const webcontainer = useWebContainer();

  const [currentStep, setCurrentStep] = useState(1);
  const [activeTab, setActiveTab] = useState<'code' | 'preview'>('code');
  const [selectedFile, setSelectedFile] = useState<FileItem | null>(null);
  
  const [steps, setSteps] = useState<Step[]>([]);

  const [files, setFiles] = useState<FileItem[]>([]);

  useEffect(() => {
    let originalFiles = [...files];
    let updateHappened = false;
    steps.filter(({status}) => status === "pending").forEach(step => {
      updateHappened = true;
      if (step?.type === StepType.CreateFile && step.path) {
        const parsedPath = step.path.split("/").filter(p => p.length > 0); // ["src", "main.tsx"] (no empty strings)
        let currentFileStructure = originalFiles;
        let currentPath = "";

        // Navigate/create folder structure
        for (let i = 0; i < parsedPath.length - 1; i++) {
          const folderName = parsedPath[i];
          currentPath = currentPath ? `${currentPath}/${folderName}` : folderName;
          
          let folder = currentFileStructure.find(x => x.name === folderName && x.type === 'folder');
          if (!folder) {
            folder = {
              name: folderName,
              type: 'folder' as const,
              path: currentPath,
              children: []
            };
            currentFileStructure.push(folder);
          }
          currentFileStructure = folder.children || [];
        }

        // Add the final file
        const fileName = parsedPath[parsedPath.length - 1];
        const finalPath = currentPath ? `${currentPath}/${fileName}` : fileName;
        let file = currentFileStructure.find(x => x.name === fileName && x.type === 'file');
        if (!file) {
          currentFileStructure.push({
            name: fileName,
            type: 'file' as const,
            path: finalPath,
            content: step.code || ''
          });
        } else {
          file.content = step.code || '';
        }
      }
    });

    if (updateHappened) {
      setFiles([...originalFiles]);
      setSteps(steps => steps.map((s: Step) => ({
        ...s,
        status: "completed" as const
      })));
    }
  }, [steps]);

  useEffect(() => {
    const createMountStructure = (files: FileItem[]): Record<string, any> => {
      const mountStructure: Record<string, any> = {};

      // Helper to recursively collect all file contents
      const collectFileContents = (fileList: FileItem[]): string[] => {
        const contents: string[] = [];
        fileList.forEach(file => {
          if (file.type === 'file' && file.content) {
            contents.push(file.content);
          }
          if (file.type === 'folder' && file.children) {
            contents.push(...collectFileContents(file.children));
          }
        });
        return contents;
      };

      // Map common imports to npm packages
      const importToPackage: Record<string, string> = {
        'react-router-dom': 'react-router-dom',
        'react-router': 'react-router-dom',
        'uuid': 'uuid',
        '@types/uuid': '@types/uuid',
        'axios': 'axios',
        'zustand': 'zustand',
        'recoil': 'recoil',
        'jotai': 'jotai',
      };

      // Extract imports from all files
      const allContents = collectFileContents(files);
      const detectedImports = new Set<string>();
      allContents.forEach(content => {
        // Match import statements like: import ... from "package" or import ... from 'package'
        const importMatches = content.matchAll(/import\s+.*?\s+from\s+["']([^"']+)["']/g);
        for (const match of importMatches) {
          const packageName = match[1];
          // Check if it's a known package or a local import
          if (importToPackage[packageName] && !packageName.startsWith('.')) {
            detectedImports.add(importToPackage[packageName]);
          }
        }
      });

      const processFile = (file: FileItem, isRootFolder: boolean): any => {  
        if (file.type === 'folder') {
          // For folders, create a directory entry
          const childrenObj: Record<string, any> = {};
          if (file.children && file.children.length > 0) {
            file.children.forEach(child => {
              const childResult = processFile(child, false);
              if (childResult) {
                childrenObj[child.name] = childResult;
              }
            });
          }
          
          const folderEntry = {
            directory: childrenObj
          };
          
          if (isRootFolder) {
            mountStructure[file.name] = folderEntry;
            return folderEntry;
          }
          return folderEntry;
        } else if (file.type === 'file') {
          const fileEntry = {
            file: {
              contents: file.content || ''
            }
          };
          
          if (isRootFolder) {
            mountStructure[file.name] = fileEntry;
            return fileEntry;
          }
          return fileEntry;
        }

        return null;
      };

      // Process each top-level file/folder
      files.forEach(file => processFile(file, true));

      // Ensure package.json has required scripts and dependencies
      if (mountStructure["package.json"]) {
        try {
          const packageJsonContent = mountStructure["package.json"].file.contents;
          const packageJson = JSON.parse(packageJsonContent);
          
          // Ensure scripts object exists
          if (!packageJson.scripts) {
            packageJson.scripts = {};
          }
          
          // Always ensure "dev" script exists for Vite
          if (!packageJson.scripts.dev) {
            packageJson.scripts.dev = "vite";
          }
          
          // Ensure dependencies object exists
          if (!packageJson.dependencies) {
            packageJson.dependencies = {};
          }
          
          // Add missing dependencies if detected
          if (detectedImports.size > 0) {
            detectedImports.forEach(pkg => {
              if (!packageJson.dependencies[pkg] && !packageJson.devDependencies?.[pkg]) {
                // Use reasonable default versions
                const versions: Record<string, string> = {
                  'react-router-dom': '^6.20.0',
                  'uuid': '^9.0.1',
                  '@types/uuid': '^9.0.7',
                  'axios': '^1.6.2',
                  'zustand': '^4.4.7',
                  'recoil': '^0.7.7',
                  'jotai': '^2.6.0',
                };
                packageJson.dependencies[pkg] = versions[pkg] || 'latest';
              }
            });
          }
          
          mountStructure["package.json"].file.contents = JSON.stringify(packageJson, null, 2);
        } catch (e) {
          console.warn('Failed to parse/update package.json:', e);
        }
      } else {
        // If no package.json exists, create a minimal one with dev script
        mountStructure["package.json"] = {
          file: {
            contents: JSON.stringify({
              name: "app",
              private: true,
              version: "0.0.0",
              type: "module",
              scripts: {
                dev: "vite",
                build: "vite build",
                preview: "vite preview"
              },
              dependencies: {
                react: "^18.3.1",
                "react-dom": "^18.3.1"
              },
              devDependencies: {
                "@vitejs/plugin-react": "^4.3.1",
                vite: "^5.4.2"
              }
            }, null, 2)
          }
        };
      }

      // Ensure there is always an index.html entry point so Vite can serve something,
      // even if the generated project forgot to create one.
      if (!mountStructure["index.html"]) {
        mountStructure["index.html"] = {
          file: {
            contents: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>App</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`,
          },
        };
      }

      // Ensure there is always a basic src/index.css if main.tsx imports it.
      const srcDir = mountStructure["src"]?.directory;
      if (srcDir) {
        if (!srcDir["index.css"]) {
          srcDir["index.css"] = {
            file: {
              contents: `:root {
  font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  color-scheme: light dark;
}

body {
  margin: 0;
}
`,
            },
          };
        }
        
        // Ensure there is always a src/main.tsx entry point
        if (!srcDir["main.tsx"]) {
          srcDir["main.tsx"] = {
            file: {
              contents: `import React from 'react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
`,
            },
          };
        }
      }

      return mountStructure;
    };
  
    const mountStructure = createMountStructure(files);
  
    // Debug: Check if src/main.tsx exists in mount structure
    if (mountStructure.src?.directory) {
      console.log('src directory contents:', Object.keys(mountStructure.src.directory));
      if (mountStructure.src.directory['main.tsx']) {
        console.log('main.tsx found:', mountStructure.src.directory['main.tsx']);
      } else {
        console.warn('main.tsx NOT found in src directory!');
      }
    } else {
      console.warn('src directory NOT found in mount structure!');
    }
    
    // Mount the structure if WebContainer is available
    console.log('Mounting structure:', mountStructure);
    if (webcontainer) {
      webcontainer.mount(mountStructure).then(() => {
        console.log('Mount completed successfully');
      }).catch((err: any) => {
        console.error('Mount failed:', err);
      });
    }
  }, [files, webcontainer]);

  async function init() {
    const response = await axios.post(`${BACKEND_URL}/template`, {
      prompt: prompt.trim()
    });
    setTemplateSet(true);
    
    const {prompts, uiPrompts} = response.data;

    setSteps(parseXml(uiPrompts[0]).map((x: Step) => ({
      ...x,
      status: "pending"
    })));

    setLoading(true);
    const stepsResponse = await axios.post(`${BACKEND_URL}/chat`, {
      messages: [...prompts, prompt].map(content => ({
        role: "user",
        content
      }))
    })

    setLoading(false);

    setSteps(s => [...s, ...parseXml(stepsResponse.data.response).map(x => ({
      ...x,
      status: "pending" as "pending"
    }))]);

    setLlmMessages([...prompts, prompt].map(content => ({
      role: "user",
      content
    })));

    setLlmMessages(x => [...x, {role: "assistant", content: stepsResponse.data.response}])
  }

  const hasInitRun = React.useRef(false);
  useEffect(() => {
    if (!hasInitRun.current) {
      hasInitRun.current = true;
      init();
    }
  }, [])

  return (
    <div className="min-h-screen bg-gray-900 flex flex-col">
      <header className="bg-gray-800 border-b border-gray-700 px-6 py-4">
        <h1 className="text-xl font-semibold text-gray-100">Website Builder</h1>
        <p className="text-sm text-gray-400 mt-1">Prompt: {prompt}</p>
      </header>
      
      <div className="flex-1 overflow-hidden">
        <div className="h-full grid grid-cols-4 gap-6 p-6">
          <div className="col-span-1 space-y-6 overflow-auto">
            <div>
              <div className="max-h-[75vh] overflow-scroll">
                <StepsList
                  steps={steps}
                  currentStep={currentStep}
                  onStepClick={setCurrentStep}
                />
              </div>
              <div>
                <div className='flex'>
                  <br />
                  {(loading || !templateSet) && <Loader />}
                  {!(loading || !templateSet) && <div className='flex'>
                    <textarea value={userPrompt} onChange={(e) => {
                    setPrompt(e.target.value)
                  }} className='p-2 w-full'></textarea>
                  <button onClick={async () => {
                    const newMessage = {
                      role: "user" as "user",
                      content: userPrompt
                    };

                    setLoading(true);
                    const stepsResponse = await axios.post(`${BACKEND_URL}/chat`, {
                      messages: [...llmMessages, newMessage]
                    });
                    setLoading(false);

                    setLlmMessages(x => [...x, newMessage]);
                    setLlmMessages(x => [...x, {
                      role: "assistant",
                      content: stepsResponse.data.response
                    }]);
                    
                    setSteps(s => [...s, ...parseXml(stepsResponse.data.response).map(x => ({
                      ...x,
                      status: "pending" as "pending"
                    }))]);

                  }} className='bg-purple-400 px-4'>Send</button>
                  </div>}
                </div>
              </div>
            </div>
          </div>
          <div className="col-span-1">
              <FileExplorer 
                files={files} 
                onFileSelect={setSelectedFile}
              />
            </div>
          <div className="col-span-2 bg-gray-900 rounded-lg shadow-lg p-4 h-[calc(100vh-8rem)]">
            <TabView activeTab={activeTab} onTabChange={setActiveTab} />
            <div className="h-[calc(100%-4rem)]">
              {activeTab === 'code' ? (
                <CodeEditor file={selectedFile} />
              ) : (
                <PreviewFrame webContainer={webcontainer} files={files} />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}