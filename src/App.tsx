import { useState, useEffect } from 'react';
import { Download, Play, RefreshCw, Search, Filter, Trash2, FileText, Lock, X } from 'lucide-react';
import { GoogleGenAI, Type } from '@google/genai';

type Job = {
  id: number;
  url: string;
  title: string;
  institution: string;
  our_profile: string;
  your_profile: string;
  your_duties: string;
  what_we_offer: string;
  about_us: string;
  application: string;
  contact: string;
  language_requirement: string | null;
  recommendation: string | null;
};

type Status = {
  status: 'idle' | 'running' | 'completed' | 'error';
  progress: number;
  total: number;
  message: string;
};

export default function App() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [scraping, setScraping] = useState<Status>({ status: 'idle', progress: 0, total: 0, message: '' });
  const [classification, setClassification] = useState<Status>({ status: 'idle', progress: 0, total: 0, message: '' });
  const [recommendationStatus, setRecommendationStatus] = useState<Status>({ status: 'idle', progress: 0, total: 0, message: '' });
  const [filter, setFilter] = useState<string>('all');
  const [search, setSearch] = useState<string>('');
  
  const [adminModal, setAdminModal] = useState<{ isOpen: boolean, action: 'clear' | 'classify' | 'recommend' | null }>({ isOpen: false, action: null });
  const [adminPassword, setAdminPassword] = useState('');
  const [adminError, setAdminError] = useState('');
  
  const [resumeModalOpen, setResumeModalOpen] = useState(false);
  const [resumeText, setResumeText] = useState('');

  const fetchJobs = async () => {
    try {
      const res = await fetch('/api/jobs');
      const data = await res.json();
      setJobs(data);
    } catch (err) {
      console.error('Failed to fetch jobs', err);
    }
  };

  const fetchStatus = async () => {
    try {
      const res = await fetch('/api/status');
      const data = await res.json();
      
      setScraping(prev => {
        if (prev.status !== 'completed' && data.scraping.status === 'completed') {
          fetchJobs();
        }
        return data.scraping;
      });
    } catch (err) {
      console.error('Failed to fetch status', err);
    }
  };

  useEffect(() => {
    fetchJobs();
    const interval = setInterval(fetchStatus, 2000);
    return () => clearInterval(interval);
  }, []);

  const handleActionClick = (action: 'clear' | 'classify' | 'recommend') => {
    setAdminModal({ isOpen: true, action });
    setAdminPassword('');
    setAdminError('');
  };

  const handleAdminSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await fetch('/api/verify-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: adminPassword })
      });
      const data = await res.json();
      
      if (data.success) {
        setAdminModal({ isOpen: false, action: null });
        if (adminModal.action === 'clear') {
          executeClearDatabase();
        } else if (adminModal.action === 'classify') {
          startClassification();
        } else if (adminModal.action === 'recommend') {
          setResumeModalOpen(true);
        }
      } else {
        setAdminError('Incorrect password');
      }
    } catch (err) {
      setAdminError('Error verifying password');
    }
  };

  const executeClearDatabase = async () => {
    try {
      await fetch('/api/jobs/clear', { method: 'POST' });
      setJobs([]);
      setScraping({ status: 'idle', progress: 0, total: 0, message: '' });
      setClassification({ status: 'idle', progress: 0, total: 0, message: '' });
      setRecommendationStatus({ status: 'idle', progress: 0, total: 0, message: '' });
    } catch (err) {
      console.error('Failed to clear database', err);
    }
  };

  const startScraping = async () => {
    try {
      await fetch('/api/scrape', { method: 'POST' });
      fetchStatus();
    } catch (err) {
      console.error('Failed to start scraping', err);
    }
  };

  const startClassification = async () => {
    try {
      setClassification({ status: 'running', progress: 0, total: 0, message: 'Fetching jobs to classify...' });
      
      // We need to fetch jobs that need classification
      const res = await fetch('/api/jobs');
      const allJobs: Job[] = await res.json();
      const jobsToClassify = allJobs.filter(j => (j.your_profile || j.our_profile || j.your_duties) && !j.language_requirement);
      
      if (jobsToClassify.length === 0) {
        setClassification({ status: 'completed', progress: 0, total: 0, message: 'No jobs to classify.' });
        return;
      }

      setClassification({ status: 'running', progress: 0, total: jobsToClassify.length, message: `Classifying ${jobsToClassify.length} jobs...` });
      
      const ai = new GoogleGenAI({ apiKey: import.meta.env.VITE_GEMINI_API_KEY || process.env.GEMINI_API_KEY });
      
      const BATCH_SIZE = 15;
      for (let i = 0; i < jobsToClassify.length; i += BATCH_SIZE) {
        const batch = jobsToClassify.slice(i, i + BATCH_SIZE);
        
        const prompt = `
You are an expert job requirement analyzer. Analyze the following "Your Profile" sections from job postings and determine the language requirement for each job.
Classify each job into exactly one of these categories:
1. "German required" (if German is explicitly required, or the text is entirely in German without mentioning English as an alternative)
2. "German and English both required" (if both languages are explicitly required, e.g., "sehr gute Deutsch- und Englischkenntnisse")
3. "German not required (English-friendly)" (if English is sufficient, or German is optional/a plus, or if the text says "Deutsch oder Englisch")

IMPORTANT RULES:
- If the text says "sehr gute Deutsch- und Englischkenntnisse" or "Deutsch und Englisch in Wort und Schrift", classify as "German and English both required".
- If the text says "Deutsch- oder Englischkenntnisse", classify as "German not required (English-friendly)".
- If the text is entirely in German and does not mention English at all, classify as "German required".

Here are the jobs:
${batch.map(j => `ID: ${j.id}\nProfile: ${j.your_profile || j.our_profile || j.your_duties}\n---`).join('\n')}

Return a JSON array of objects with "id" (number) and "category" (string, exact match to one of the 3 categories above).
`;

        let retries = 0;
        const maxRetries = 4;
        let success = false;

        while (retries < maxRetries && !success) {
          try {
            const response = await ai.models.generateContent({
              model: "gemini-3-flash-preview",
              contents: prompt,
              config: {
                responseMimeType: "application/json",
                responseSchema: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      id: { type: Type.NUMBER },
                      category: { type: Type.STRING }
                    },
                    required: ["id", "category"]
                  }
                }
              }
            });
            
            let jsonStr = response.text || '[]';
            if (jsonStr.startsWith('```json')) {
              jsonStr = jsonStr.replace(/^```json\n/, '').replace(/\n```$/, '');
            } else if (jsonStr.startsWith('```')) {
              jsonStr = jsonStr.replace(/^```\n/, '').replace(/\n```$/, '');
            }
            const results = JSON.parse(jsonStr);
            
            // Send results back to backend to update DB
            await fetch('/api/jobs/update-language', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(results)
            });
            
            success = true;
          } catch (err: any) {
            retries++;
            console.error(`Error classifying batch ${i} (attempt ${retries}):`, err);
            
            if (retries >= maxRetries) {
              console.error(`Failed to classify batch ${i} after ${maxRetries} attempts.`);
              // We don't throw here so we can continue with the next batch
            } else {
              // Exponential backoff: 2s, 4s, 8s + random jitter
              const waitTime = Math.pow(2, retries) * 1000 + Math.random() * 1000;
              setClassification(prev => ({ 
                ...prev, 
                message: `API busy. Retrying batch in ${Math.round(waitTime/1000)}s... (Attempt ${retries}/${maxRetries - 1})` 
              }));
              await new Promise(resolve => setTimeout(resolve, waitTime));
            }
          }
        }
        
        setClassification({ 
          status: 'running', 
          progress: Math.min(i + BATCH_SIZE, jobsToClassify.length), 
          total: jobsToClassify.length, 
          message: `Classifying ${jobsToClassify.length} jobs...` 
        });
      }
      
      setClassification({ status: 'completed', progress: jobsToClassify.length, total: jobsToClassify.length, message: 'Classification completed successfully.' });
      fetchJobs();
    } catch (err: any) {
      console.error('Failed to start classification', err);
      setClassification({ status: 'error', progress: 0, total: 0, message: err.message });
    }
  };

  const startRecommendation = async () => {
    setResumeModalOpen(false);
    if (!resumeText.trim()) return;

    try {
      setRecommendationStatus({ status: 'running', progress: 0, total: 0, message: 'Fetching jobs to evaluate...' });
      
      const res = await fetch('/api/jobs');
      const allJobs: Job[] = await res.json();
      const jobsToEvaluate = allJobs.filter(j => j.your_profile || j.our_profile || j.your_duties);
      
      if (jobsToEvaluate.length === 0) {
        setRecommendationStatus({ status: 'completed', progress: 0, total: 0, message: 'No jobs to evaluate.' });
        return;
      }

      setRecommendationStatus({ status: 'running', progress: 0, total: jobsToEvaluate.length, message: `Evaluating ${jobsToEvaluate.length} jobs...` });
      
      const ai = new GoogleGenAI({ apiKey: import.meta.env.VITE_GEMINI_API_KEY || process.env.GEMINI_API_KEY });
      
      const BATCH_SIZE = 10;
      for (let i = 0; i < jobsToEvaluate.length; i += BATCH_SIZE) {
        const batch = jobsToEvaluate.slice(i, i + BATCH_SIZE);
        
        const prompt = `
You are an expert technical recruiter. I will provide my resume/CV, and a list of job descriptions.
Evaluate each job against my resume and classify it as exactly one of:
- "Recommended"
- "Not Recommended"

My Resume:
${resumeText}

Jobs to evaluate:
${batch.map(j => `ID: ${j.id}\nTitle: ${j.title}\nProfile/Duties: ${j.your_profile || j.your_duties || j.our_profile}\n---`).join('\n')}

Return a JSON array of objects with "id" (number) and "recommendation" (string, exact match to one of the 2 categories above).
`;

        let retries = 0;
        const maxRetries = 4;
        let success = false;

        while (retries < maxRetries && !success) {
          try {
            const response = await ai.models.generateContent({
              model: "gemini-3.1-pro-preview",
              contents: prompt,
              config: {
                responseMimeType: "application/json",
                responseSchema: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      id: { type: Type.NUMBER },
                      recommendation: { type: Type.STRING }
                    },
                    required: ["id", "recommendation"]
                  }
                }
              }
            });
            
            let jsonStr = response.text || '[]';
            if (jsonStr.startsWith('```json')) {
              jsonStr = jsonStr.replace(/^```json\n/, '').replace(/\n```$/, '');
            } else if (jsonStr.startsWith('```')) {
              jsonStr = jsonStr.replace(/^```\n/, '').replace(/\n```$/, '');
            }
            const results = JSON.parse(jsonStr);
            
            await fetch('/api/jobs/update-recommendation', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(results)
            });
            
            success = true;
          } catch (err: any) {
            retries++;
            console.error(`Error evaluating batch ${i} (attempt ${retries}):`, err);
            
            if (retries >= maxRetries) {
              console.error(`Failed to evaluate batch ${i} after ${maxRetries} attempts.`);
            } else {
              const waitTime = Math.pow(2, retries) * 1000 + Math.random() * 1000;
              setRecommendationStatus(prev => ({ 
                ...prev, 
                message: `API busy. Retrying batch in ${Math.round(waitTime/1000)}s... (Attempt ${retries}/${maxRetries - 1})` 
              }));
              await new Promise(resolve => setTimeout(resolve, waitTime));
            }
          }
        }
        
        setRecommendationStatus({ 
          status: 'running', 
          progress: Math.min(i + BATCH_SIZE, jobsToEvaluate.length), 
          total: jobsToEvaluate.length, 
          message: `Evaluating ${jobsToEvaluate.length} jobs...` 
        });
      }
      
      setRecommendationStatus({ status: 'completed', progress: jobsToEvaluate.length, total: jobsToEvaluate.length, message: 'Recommendation completed successfully.' });
      fetchJobs();
    } catch (err: any) {
      console.error('Failed to start recommendation', err);
      setRecommendationStatus({ status: 'error', progress: 0, total: 0, message: err.message });
    }
  };

  const handleExportCSV = async () => {
    try {
      const res = await fetch('/api/jobs/csv');
      if (!res.ok) throw new Error('Failed to fetch CSV');
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'jobs.csv';
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err) {
      console.error('Error exporting CSV:', err);
    }
  };

  const filteredJobs = jobs.filter(job => {
    if (filter !== 'all' && job.language_requirement !== filter) return false;
    if (search && !job.title.toLowerCase().includes(search.toLowerCase()) && !job.institution.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 p-8 font-sans">
      <div className="max-w-7xl mx-auto space-y-8">
        
        <header className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-slate-900">RWTH Job Scraper</h1>
            <p className="text-slate-500 mt-1">Scrape, classify, and export jobs from the RWTH Aachen job portal.</p>
          </div>
          
          <div className="flex flex-wrap items-center gap-3">
            <button 
              onClick={() => handleActionClick('clear')}
              disabled={scraping.status === 'running' || classification.status === 'running' || recommendationStatus.status === 'running'}
              className="flex items-center gap-2 px-4 py-2 bg-rose-100 text-rose-700 rounded-lg hover:bg-rose-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors font-medium text-sm"
            >
              <Trash2 className="w-4 h-4" />
              Clear DB
            </button>
            
            <button 
              onClick={startScraping}
              disabled={scraping.status === 'running'}
              className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors font-medium text-sm"
            >
              {scraping.status === 'running' ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
              {scraping.status === 'running' ? 'Scraping...' : 'Start Scraping'}
            </button>
            
            <button 
              onClick={() => handleActionClick('classify')}
              disabled={classification.status === 'running' || jobs.length === 0}
              className="flex items-center gap-2 px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors font-medium text-sm"
            >
              {classification.status === 'running' ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />}
              {classification.status === 'running' ? 'Classifying...' : 'Classify Languages'}
            </button>

            <button 
              onClick={() => handleActionClick('recommend')}
              disabled={recommendationStatus.status === 'running' || jobs.length === 0}
              className="flex items-center gap-2 px-4 py-2 bg-amber-500 text-white rounded-lg hover:bg-amber-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors font-medium text-sm"
            >
              {recommendationStatus.status === 'running' ? <RefreshCw className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />}
              {recommendationStatus.status === 'running' ? 'Evaluating...' : 'Recommend (Resume)'}
            </button>
          </div>
        </header>

        {scraping.status === 'running' && (
          <div className="bg-white p-6 rounded-xl shadow-sm border border-slate-200 space-y-4">
            <div className="space-y-2">
              <div className="flex justify-between text-sm font-medium text-slate-700">
                <span>Scraping Jobs</span>
                <span>{scraping.progress} / {scraping.total}</span>
              </div>
              <div className="w-full bg-slate-100 rounded-full h-2.5">
                <div className="bg-indigo-600 h-2.5 rounded-full transition-all duration-300" style={{ width: `${scraping.total ? (scraping.progress / scraping.total) * 100 : 0}%` }}></div>
              </div>
              <p className="text-xs text-slate-500">{scraping.message}</p>
            </div>
          </div>
        )}

        {classification.status === 'running' && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm">
            <div className="bg-white p-8 rounded-2xl shadow-xl max-w-md w-full mx-4 space-y-6">
              <div className="text-center space-y-2">
                <h3 className="text-xl font-bold text-slate-900">Classifying Jobs</h3>
                <p className="text-sm text-slate-500">{classification.message}</p>
              </div>
              
              <div className="space-y-2">
                <div className="flex justify-between text-sm font-medium text-slate-700">
                  <span>Progress</span>
                  <span>{classification.progress} / {classification.total}</span>
                </div>
                <div className="w-full bg-slate-100 rounded-full h-3 overflow-hidden">
                  <div 
                    className="bg-emerald-600 h-full rounded-full transition-all duration-500 ease-out" 
                    style={{ width: `${classification.total ? (classification.progress / classification.total) * 100 : 0}%` }}
                  ></div>
                </div>
              </div>
            </div>
          </div>
        )}

        {recommendationStatus.status === 'running' && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm">
            <div className="bg-white p-8 rounded-2xl shadow-xl max-w-md w-full mx-4 space-y-6">
              <div className="text-center space-y-2">
                <h3 className="text-xl font-bold text-slate-900">Evaluating Resume</h3>
                <p className="text-sm text-slate-500">{recommendationStatus.message}</p>
              </div>
              
              <div className="space-y-2">
                <div className="flex justify-between text-sm font-medium text-slate-700">
                  <span>Progress</span>
                  <span>{recommendationStatus.progress} / {recommendationStatus.total}</span>
                </div>
                <div className="w-full bg-slate-100 rounded-full h-3 overflow-hidden">
                  <div 
                    className="bg-amber-500 h-full rounded-full transition-all duration-500 ease-out" 
                    style={{ width: `${recommendationStatus.total ? (recommendationStatus.progress / recommendationStatus.total) * 100 : 0}%` }}
                  ></div>
                </div>
              </div>
            </div>
          </div>
        )}

        {adminModal.isOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm">
            <div className="bg-white p-8 rounded-2xl shadow-xl max-w-md w-full mx-4 space-y-6 relative">
              <button 
                onClick={() => setAdminModal({ isOpen: false, action: null })}
                className="absolute top-4 right-4 text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
              
              <div className="space-y-2">
                <h3 className="text-xl font-bold text-slate-900 flex items-center gap-2">
                  <Lock className="w-5 h-5 text-indigo-600" />
                  Admin Access Required
                </h3>
                <p className="text-sm text-slate-500">
                  Only admins can delete or modify the database. If new jobs are not showing in the table, click <strong>Start Scraper</strong>.
                </p>
                <div className="bg-amber-50 border border-amber-200 text-amber-800 text-xs p-3 rounded-lg mt-2">
                  <strong>Note:</strong> Only admins can run these functions due to API rate limits. Please notify an admin if there are new unclassified jobs.
                </div>
              </div>
              
              <form onSubmit={handleAdminSubmit} className="space-y-4">
                <div className="space-y-1">
                  <label className="text-sm font-medium text-slate-700">Admin Password</label>
                  <input 
                    type="password" 
                    value={adminPassword}
                    onChange={(e) => setAdminPassword(e.target.value)}
                    className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                    placeholder="Enter password..."
                    autoFocus
                  />
                  {adminError && <p className="text-sm text-rose-500">{adminError}</p>}
                </div>
                
                <button 
                  type="submit"
                  className="w-full py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 font-medium transition-colors"
                >
                  Verify & Continue
                </button>
              </form>
            </div>
          </div>
        )}

        {resumeModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm">
            <div className="bg-white p-8 rounded-2xl shadow-xl max-w-2xl w-full mx-4 space-y-6 relative">
              <button 
                onClick={() => setResumeModalOpen(false)}
                className="absolute top-4 right-4 text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
              
              <div className="space-y-2">
                <h3 className="text-xl font-bold text-slate-900 flex items-center gap-2">
                  <FileText className="w-5 h-5 text-amber-500" />
                  Paste Your Resume/CV
                </h3>
                <p className="text-sm text-slate-500">
                  The AI will evaluate every job description against your resume and recommend the best matches.
                </p>
              </div>
              
              <div className="space-y-4">
                <textarea 
                  value={resumeText}
                  onChange={(e) => setResumeText(e.target.value)}
                  className="w-full h-64 px-4 py-3 border border-slate-300 rounded-lg focus:ring-2 focus:ring-amber-500 focus:border-amber-500 outline-none resize-none font-mono text-sm"
                  placeholder="Paste your full resume text here..."
                />
                
                <button 
                  onClick={startRecommendation}
                  disabled={!resumeText.trim()}
                  className="w-full py-3 bg-amber-500 text-white rounded-lg hover:bg-amber-600 font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Start Evaluation
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row gap-4 justify-between items-center bg-slate-50/50">
            <div className="relative w-full sm:w-96">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <input 
                type="text" 
                placeholder="Search jobs..." 
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full pl-9 pr-4 py-2 bg-white border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all"
              />
            </div>
            
            <div className="flex items-center gap-2 w-full sm:w-auto">
              <button 
                onClick={handleExportCSV}
                className="flex items-center gap-2 px-3 py-2 bg-white border border-slate-200 text-slate-700 rounded-lg hover:bg-slate-50 transition-colors font-medium text-sm"
              >
                <Download className="w-4 h-4" />
                Export CSV
              </button>
              <Filter className="w-4 h-4 text-slate-400 ml-2" />
              <select 
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                className="w-full sm:w-auto px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all"
              >
                <option value="all">All Languages</option>
                <option value="German required">German required</option>
                <option value="German and English both required">German & English required</option>
                <option value="German not required (English-friendly)">English-friendly</option>
              </select>
            </div>
          </div>
          
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-slate-500 font-medium border-b border-slate-200">
                <tr>
                  <th className="px-6 py-4 whitespace-nowrap">ID</th>
                  <th className="px-6 py-4">Title</th>
                  <th className="px-6 py-4">Institution</th>
                  <th className="px-6 py-4 whitespace-nowrap">Language Req.</th>
                  <th className="px-6 py-4 whitespace-nowrap">Recommendation</th>
                  <th className="px-6 py-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredJobs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-6 py-12 text-center text-slate-500">
                      {jobs.length === 0 ? "No jobs found. Start scraping to populate the database." : "No jobs match your filters."}
                    </td>
                  </tr>
                ) : (
                  filteredJobs.map(job => (
                    <tr key={job.id} className="hover:bg-slate-50/50 transition-colors">
                      <td className="px-6 py-4 text-slate-500">#{job.id}</td>
                      <td className="px-6 py-4 font-medium text-slate-900 max-w-md truncate" title={job.title}>{job.title}</td>
                      <td className="px-6 py-4 text-slate-600 max-w-xs truncate" title={job.institution}>{job.institution}</td>
                      <td className="px-6 py-4">
                        {job.language_requirement ? (
                          <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                            job.language_requirement.includes('not required') 
                              ? 'bg-emerald-100 text-emerald-800'
                              : job.language_requirement.includes('both')
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-rose-100 text-rose-800'
                          }`}>
                            {job.language_requirement}
                          </span>
                        ) : (
                          <span className="text-slate-400 text-xs italic">Unclassified</span>
                        )}
                      </td>
                      <td className="px-6 py-4">
                        {job.recommendation ? (
                          <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                            job.recommendation === 'Recommended'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-slate-100 text-slate-600'
                          }`}>
                            {job.recommendation}
                          </span>
                        ) : (
                          <span className="text-slate-400 text-xs italic">-</span>
                        )}
                      </td>
                      <td className="px-6 py-4 text-right">
                        <a 
                          href={job.url} 
                          target="_blank" 
                          rel="noopener noreferrer"
                          className="text-indigo-600 hover:text-indigo-700 font-medium text-sm"
                        >
                          View
                        </a>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          
          <div className="p-4 border-t border-slate-200 bg-slate-50 text-xs text-slate-500 text-center">
            Showing {filteredJobs.length} of {jobs.length} jobs
          </div>
        </div>
        
      </div>
    </div>
  );
}
