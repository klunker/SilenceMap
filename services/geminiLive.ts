import { GoogleGenAI, LiveServerMessage, Modality, Type, FunctionDeclaration } from '@google/genai';
import { createAudioBlob, decodeAudioData, downsampleTo16k } from './audioUtils';

// Define Tools
const measureNoiseTool: FunctionDeclaration = {
  name: 'measureCurrentNoiseLevel',
  description: 'Measures the current ambient noise level in decibels (dB) using the user\'s microphone.',
  parameters: { type: Type.OBJECT, properties: {} },
};

const findZenRouteTool: FunctionDeclaration = {
  name: 'findZenRoute',
  description: 'Finds a quiet "Zen" walking or biking route to a specific destination.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      destination: { type: Type.STRING, description: 'The name of the place the user wants to go.' },
      mode: { type: Type.STRING, description: 'Transport mode: "WALKING" or "BICYCLING".' },
    },
    required: ['destination'],
  },
};

const getQuietPlacesTool: FunctionDeclaration = {
  name: 'getQuietPlacesNearby',
  description: 'Finds highly-rated quiet places (parks, cafes) nearby.',
  parameters: { type: Type.OBJECT, properties: {} },
};

interface LiveCallbacks {
  onAudioData: (blob: Blob) => void; // Sends input audio
  onVolumeChange: (vol: number) => void; // For UI viz
  onToolCall: (name: string, args: any) => Promise<any>;
  onStatusChange: (status: 'connected' | 'disconnected' | 'error') => void;
}

export class GeminiLiveService {
  private ai: GoogleGenAI;
  private sessionPromise: Promise<any> | null = null;
  private inputAudioContext: AudioContext | null = null;
  private outputAudioContext: AudioContext | null = null;
  private nextStartTime = 0;
  private sources = new Set<AudioBufferSourceNode>();
  private stream: MediaStream | null = null;
  private scriptProcessor: ScriptProcessorNode | null = null;
  private analyser: AnalyserNode | null = null;
  
  constructor() {
    this.ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
  }

  async connect(callbacks: LiveCallbacks) {
    try {
      // Use system default sample rate to prevent connection errors
      this.inputAudioContext = new (window.AudioContext || (window as any).webkitAudioContext)();
      this.outputAudioContext = new (window.AudioContext || (window as any).webkitAudioContext)();
      
      // Setup Input
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const source = this.inputAudioContext.createMediaStreamSource(this.stream);
      
      // Analyser for local visualization
      this.analyser = this.inputAudioContext.createAnalyser();
      this.analyser.fftSize = 256;
      source.connect(this.analyser);
      
      // Processor for sending to Gemini
      this.scriptProcessor = this.inputAudioContext.createScriptProcessor(4096, 1, 1);
      source.connect(this.scriptProcessor);
      this.scriptProcessor.connect(this.inputAudioContext.destination);

      // Start Gemini Session
      this.sessionPromise = this.ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-09-2025',
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: `You are the AI assistant for SilenceMap. 
          Your goal is to help users find peace and quiet in the city. 
          You can measure noise levels, find "Zen" routes (quietest paths), and recommend quiet cafes/parks.
          Speak in a calm, soothing, yet informative tone. 
          If the user asks to measure noise, call the tool. 
          If the user is stressed, suggest a nearby quiet park.`,
          tools: [{ functionDeclarations: [measureNoiseTool, findZenRouteTool, getQuietPlacesTool] }],
        },
        callbacks: {
          onopen: () => {
            console.log('Gemini Live Connected');
            callbacks.onStatusChange('connected');
            
            // Start sending audio loop
            if (this.scriptProcessor && this.inputAudioContext) {
              this.scriptProcessor.onaudioprocess = (e) => {
                const inputData = e.inputBuffer.getChannelData(0);
                
                // Downsample to 16kHz for Gemini
                const downsampledData = downsampleTo16k(inputData, this.inputAudioContext!.sampleRate);
                const blob = createAudioBlob(downsampledData);
                
                // Update local viz volume
                if (this.analyser) {
                   const dataArray = new Uint8Array(this.analyser.frequencyBinCount);
                   this.analyser.getByteFrequencyData(dataArray);
                   const avg = dataArray.reduce((a, b) => a + b, 0) / dataArray.length;
                   callbacks.onVolumeChange(avg);
                }

                this.sessionPromise?.then(session => {
                  session.sendRealtimeInput({ media: blob });
                });
              };
            }
          },
          onmessage: async (msg: LiveServerMessage) => {
            // Handle Audio Output
            const audioData = msg.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
            if (audioData && this.outputAudioContext) {
              this.nextStartTime = Math.max(this.nextStartTime, this.outputAudioContext.currentTime);
              const buffer = await decodeAudioData(audioData, this.outputAudioContext);
              const source = this.outputAudioContext.createBufferSource();
              source.buffer = buffer;
              source.connect(this.outputAudioContext.destination);
              source.start(this.nextStartTime);
              this.nextStartTime += buffer.duration;
              this.sources.add(source);
              source.onended = () => this.sources.delete(source);
            }

            // Handle Tool Calls
            if (msg.toolCall) {
              for (const fc of msg.toolCall.functionCalls) {
                console.log('Tool Call:', fc.name);
                const result = await callbacks.onToolCall(fc.name, fc.args);
                this.sessionPromise?.then(session => {
                  session.sendToolResponse({
                    functionResponses: {
                      id: fc.id,
                      name: fc.name,
                      response: { result: result } // Ensure result is wrapped in object
                    }
                  });
                });
              }
            }
          },
          onclose: () => callbacks.onStatusChange('disconnected'),
          onerror: (e) => {
            console.error(e);
            callbacks.onStatusChange('error');
          }
        }
      });

    } catch (err) {
      console.error('Connection failed', err);
      callbacks.onStatusChange('error');
    }
  }

  async disconnect() {
    if (this.stream) {
      this.stream.getTracks().forEach(t => t.stop());
      this.stream = null;
    }
    if (this.scriptProcessor) {
      this.scriptProcessor.disconnect();
      this.scriptProcessor = null;
    }
    if (this.inputAudioContext) {
      this.inputAudioContext.close();
    }
    if (this.outputAudioContext) {
      this.outputAudioContext.close();
    }
    // Stop all playing sources
    this.sources.forEach(s => s.stop());
    this.sources.clear();
    
    // Close session if possible
    this.sessionPromise = null;
  }
}