import express from "express";
import { createServer as createViteServer } from "vite";
import Database from "better-sqlite3";
import * as cheerio from "cheerio";
import { stringify } from "csv-stringify/sync";

const db = new Database("jobs.db");

db.exec(`
  CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    url TEXT UNIQUE,
    title TEXT,
    institution TEXT,
    our_profile TEXT,
    your_profile TEXT,
    your_duties TEXT,
    what_we_offer TEXT,
    about_us TEXT,
    application TEXT,
    contact TEXT,
    language_requirement TEXT
  )
`);

try {
  db.exec("ALTER TABLE jobs ADD COLUMN recommendation TEXT");
} catch (e) {
  // Column might already exist
}

const app = express();
const PORT = 3000;

app.use(express.json());

let scrapingStatus = { status: 'idle', progress: 0, total: 0, message: '' };
let classificationStatus = { status: 'idle', progress: 0, total: 0, message: '' };

app.get("/api/status", (req, res) => {
  res.json({ scraping: scrapingStatus, classification: classificationStatus });
});

app.get("/api/jobs", (req, res) => {
  const jobs = db.prepare("SELECT * FROM jobs ORDER BY id DESC").all();
  res.json(jobs);
});

app.get("/api/jobs/csv", (req, res) => {
  try {
    const jobs = db.prepare("SELECT * FROM jobs ORDER BY id DESC").all();
    
    const header = ["id", "url", "title", "institution", "our_profile", "your_profile", "your_duties", "what_we_offer", "about_us", "application", "contact", "language_requirement", "recommendation"];
    
    const escapeCsv = (str: any) => {
      if (str === null || str === undefined) return '""';
      const s = String(str).replace(/"/g, '""');
      return `"${s}"`;
    };

    const csvRows = [header.join(",")];
    for (const job of jobs as any[]) {
      const row = header.map(h => escapeCsv(job[h]));
      csvRows.push(row.join(","));
    }
    
    res.header('Content-Type', 'text/csv');
    res.attachment('jobs.csv');
    res.send(csvRows.join("\n"));
  } catch (err: any) {
    res.status(500).send(err.message);
  }
});

async function scrapeJobs() {
  scrapingStatus = { status: 'running', progress: 0, total: 0, message: 'Fetching main page...' };
  try {
    const res = await fetch('https://www.rwth-aachen.de/cms/root/wir/karriere/~buym/rwth-jobportal/?showall=1&lidx=1');
    const html = await res.text();
    const $ = cheerio.load(html);
    
    const links = new Set<string>();
    $('a').each((i, el) => {
      const href = $(el).attr('href');
      if (href && href.includes('/file/')) {
        links.add('https://www.rwth-aachen.de' + href);
      }
    });
    
    const jobUrls = Array.from(links);
    scrapingStatus.total = jobUrls.length;
    scrapingStatus.message = `Found ${jobUrls.length} jobs. Scraping details...`;
    
    const insertJob = db.prepare(`
      INSERT INTO jobs (url, title, institution, our_profile, your_profile, your_duties, what_we_offer, about_us, application, contact)
      VALUES (@url, @title, @institution, @our_profile, @your_profile, @your_duties, @what_we_offer, @about_us, @application, @contact)
      ON CONFLICT(url) DO UPDATE SET
        title = excluded.title,
        institution = excluded.institution,
        our_profile = excluded.our_profile,
        your_profile = excluded.your_profile,
        your_duties = excluded.your_duties,
        what_we_offer = excluded.what_we_offer,
        about_us = excluded.about_us,
        application = excluded.application,
        contact = excluded.contact
    `);

    for (let i = 0; i < jobUrls.length; i++) {
      const url = jobUrls[i];
      try {
        const jobRes = await fetch(url);
        const jobHtml = await jobRes.text();
        const $job = cheerio.load(jobHtml);
        
        const title = $job('h1').text().trim();
        
        const sections: Record<string, string> = {};
        let currentSection = 'Contact';
        let content = '';

        $job('.text').children().each((idx, el) => {
          if ($job(el).is('h2, h3, h4')) {
            if (content.trim()) {
              sections[currentSection] = content.trim();
            }
            currentSection = $job(el).text().trim();
            content = '';
          } else {
            content += $job(el).text().trim() + '\n';
          }
        });
        if (content.trim()) {
          sections[currentSection] = content.trim();
        }
        
        const getSection = (keys: string[]) => {
          for (const key of keys) {
            const foundKey = Object.keys(sections).find(k => k.toLowerCase().includes(key.toLowerCase()));
            if (foundKey) return sections[foundKey];
          }
          return '';
        };

        insertJob.run({
          url,
          title,
          institution: getSection(['Institution', 'Anbieter']),
          our_profile: getSection(['Our Profile', 'Unser Profil']),
          your_profile: getSection(['Your Profile', 'Ihr Profil']),
          your_duties: getSection(['Your Duties', 'Ihre Aufgaben']),
          what_we_offer: getSection(['What We Offer', 'Wir bieten']),
          about_us: getSection(['About us', 'Über uns']),
          application: getSection(['Application', 'Bewerbung']),
          contact: getSection(['Contact', 'Kontakt'])
        });
      } catch (err) {
        console.error(`Error scraping ${url}:`, err);
      }
      scrapingStatus.progress = i + 1;
    }
    scrapingStatus.status = 'completed';
    scrapingStatus.message = 'Scraping completed successfully.';
  } catch (err: any) {
    scrapingStatus.status = 'error';
    scrapingStatus.message = err.message;
  }
}

app.post("/api/verify-admin", (req, res) => {
  const { password } = req.body;
  if (password === process.env.ADMIN_SECRET) {
    res.json({ success: true });
  } else {
    res.status(401).json({ error: "Invalid password" });
  }
});

app.post("/api/jobs/clear", (req, res) => {
  try {
    db.prepare("DELETE FROM jobs").run();
    res.json({ success: true, message: 'Database cleared' });
  } catch (err: any) {
    console.error("Error clearing database:", err);
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/scrape", (req, res) => {
  if (scrapingStatus.status === 'running') {
    return res.status(400).json({ error: 'Scraping already in progress' });
  }
  scrapeJobs();
  res.json({ message: 'Scraping started' });
});

app.post("/api/jobs/update-language", (req, res) => {
  try {
    const results = req.body;
    if (!Array.isArray(results)) {
      return res.status(400).json({ error: 'Expected an array of results' });
    }
    
    const updateJob = db.prepare("UPDATE jobs SET language_requirement = @category WHERE id = @id");
    
    const transaction = db.transaction((res: any[]) => {
      for (const r of res) {
        updateJob.run({ id: r.id, category: r.category });
      }
    });
    transaction(results);
    
    res.json({ success: true });
  } catch (err: any) {
    console.error("Error updating language requirements:", err);
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/jobs/update-recommendation", (req, res) => {
  try {
    const results = req.body;
    if (!Array.isArray(results)) {
      return res.status(400).json({ error: 'Expected an array of results' });
    }
    
    const updateJob = db.prepare("UPDATE jobs SET recommendation = @recommendation WHERE id = @id");
    
    const transaction = db.transaction((res: any[]) => {
      for (const r of res) {
        updateJob.run({ id: r.id, recommendation: r.recommendation });
      }
    });
    transaction(results);
    
    res.json({ success: true });
  } catch (err: any) {
    console.error("Error updating recommendations:", err);
    res.status(500).json({ error: err.message });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static("dist"));
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
