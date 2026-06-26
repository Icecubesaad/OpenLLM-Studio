/**
 * Check which ports are responding
 */

const ports = [
  { port: 1420, name: 'Vite Dev Server (Frontend)' },
  { port: 11434, name: 'Ollama API' },
  { port: 12434, name: 'Local Runtime (llama.cpp)' },
];

async function checkPort(port: number, name: string) {
  try {
    const response = await fetch(`http://localhost:${port}`, {
      method: 'GET',
      signal: AbortSignal.timeout(2000),
    });
    console.log(`✓ Port ${port} (${name}): ${response.status} ${response.statusText}`);
    return true;
  } catch (error) {
    console.log(`✗ Port ${port} (${name}): Not responding`);
    return false;
  }
}

async function checkAll() {
  console.log('Checking OpenLLM Studio ports...\n');
  
  for (const { port, name } of ports) {
    await checkPort(port, name);
  }
  
  console.log('\n---');
  console.log('To run the real model test:');
  console.log('1. Make sure OpenLLM Studio app is running');
  console.log('2. Load a model (e.g., Qwen 2.5 3B)');
  console.log('3. Run: npm run test:real-agent');
}

checkAll();
