const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const cors = require('cors');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// Enable CORS for all routes
app.use(cors());
app.use(express.json());

// Store active pet findings with deduplication
let activePets = [];
const MAX_PETS = 100; // Increased limit
const seenServers = new Map(); // Track server keys to prevent duplicates

// WebSocket connections
const clients = new Set();

wss.on('connection', (ws) => {
    console.log('New client connected');
    clients.add(ws);
    
    // Clean expired before sending
    cleanupExpired();
    
    // Send existing pets to new client
    ws.send(JSON.stringify({
        type: 'initial',
        pets: activePets
    }));
    
    ws.on('close', () => {
        console.log('Client disconnected');
        clients.delete(ws);
    });
    
    ws.on('error', (error) => {
        console.error('WebSocket error:', error);
        clients.delete(ws);
    });
});

// Broadcast to all connected clients
function broadcast(data) {
    const message = JSON.stringify(data);
    clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
            client.send(message);
        }
    });
}

// Cleanup expired pets
function cleanupExpired() {
    const before = activePets.length;
    const now = Date.now();
    
    activePets = activePets.filter(pet => {
        if (pet.expiresAt <= now) {
            // Remove from seen servers when expired
            const serverKey = `${pet.jobId}_${pet.placeId}`;
            seenServers.delete(serverKey);
            return false;
        }
        return true;
    });
    
    const removed = before - activePets.length;
    if (removed > 0) {
        console.log(`Cleaned up ${removed} expired findings`);
    }
    
    return removed;
}

// REST API endpoint for scanner to post findings
app.post('/api/found', (req, res) => {
    try {
        const { pets, jobId, placeId, timestamp } = req.body;
        
        // Validation
        if (!pets || !Array.isArray(pets) || pets.length === 0) {
            return res.status(400).json({ error: 'Invalid pets array' });
        }
        
        if (!jobId || !placeId) {
            return res.status(400).json({ error: 'Missing jobId or placeId' });
        }
        
        // Validate jobId and placeId are strings
        if (typeof jobId !== 'string' || typeof placeId !== 'string') {
            return res.status(400).json({ error: 'Invalid jobId or placeId format' });
        }
        
        // Check for duplicate server
        const serverKey = `${jobId}_${placeId}`;
        
        if (seenServers.has(serverKey)) {
            // Server already exists, update pets and refresh expiration
            const existingIndex = activePets.findIndex(
                p => p.jobId === jobId && p.placeId === placeId
            );
            
            if (existingIndex !== -1) {
                // Update existing finding
                activePets[existingIndex].pets = pets;
                activePets[existingIndex].timestamp = timestamp || Date.now();
                activePets[existingIndex].expiresAt = Date.now() + (5 * 60 * 1000);
                
                console.log(`Updated finding: ${pets.length} pet(s) - JobId: ${jobId}`);
                
                return res.json({ 
                    success: true, 
                    message: 'Finding updated',
                    petsFound: pets.length,
                    updated: true
                });
            }
        }
        
        // New finding
        const finding = {
            id: Date.now() + Math.random(),
            pets: pets,
            jobId: jobId,
            placeId: placeId,
            timestamp: timestamp || Date.now(),
            expiresAt: Date.now() + (5 * 60 * 1000) // Expire after 5 minutes
        };
        
        // Add to tracking
        seenServers.set(serverKey, Date.now());
        
        // Add to active pets
        activePets.unshift(finding);
        
        // Keep only MAX_PETS
        if (activePets.length > MAX_PETS) {
            const removed = activePets.splice(MAX_PETS);
            // Remove from seen servers
            removed.forEach(pet => {
                const key = `${pet.jobId}_${pet.placeId}`;
                seenServers.delete(key);
            });
        }
        
        // Broadcast to all connected clients
        broadcast({
            type: 'new_finding',
            finding: finding
        });
        
        console.log(`New finding: ${pets.length} pet(s) - JobId: ${jobId}`);
        
        res.json({ 
            success: true, 
            message: 'Finding recorded',
            petsFound: pets.length,
            updated: false
        });
        
    } catch (error) {
        console.error('Error processing finding:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Get all active findings
app.get('/api/pets', (req, res) => {
    // Clean expired pets before returning
    cleanupExpired();
    
    res.json({
        success: true,
        pets: activePets,
        count: activePets.length
    });
});

// Clear all findings (for testing)
app.post('/api/clear', (req, res) => {
    activePets = [];
    seenServers.clear();
    broadcast({ type: 'cleared' });
    res.json({ success: true, message: 'All findings cleared' });
});

// Health check
app.get('/health', (req, res) => {
    res.json({ 
        status: 'ok', 
        timestamp: Date.now(),
        activePets: activePets.length,
        connectedClients: clients.size,
        trackedServers: seenServers.size
    });
});

// Root endpoint
app.get('/', (req, res) => {
    res.json({
        service: 'Brainrot Pet Tracker API',
        version: '1.0.0',
        endpoints: {
            'POST /api/found': 'Submit new pet finding',
            'GET /api/pets': 'Get all active findings',
            'POST /api/clear': 'Clear all findings',
            'GET /health': 'Health check',
            'WS /': 'WebSocket for real-time updates'
        }
    });
});

// Cleanup expired pets every 30 seconds (more frequent)
setInterval(() => {
    const removed = cleanupExpired();
    
    if (removed > 0) {
        broadcast({
            type: 'cleanup',
            removed: removed
        });
    }
}, 30000); // 30 seconds instead of 60

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT}`);
    console.log(`📡 WebSocket server ready`);
    console.log(`🔍 Max findings: ${MAX_PETS}`);
});