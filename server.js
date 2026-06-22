const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const http = require('http');
const { Server } = require('socket.io');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());

// 1. DATABASE CONNECTION
mongoose.connect(process.env.MONGO_URI)
  .then(() => console.log("MongoDB connected successfully"))
  .catch(err => console.log("Database note: App is ready. Local Mongo service can be connected later."));

// 2. USER SCHEMA & MODEL (Week 1)
const userSchema = new mongoose.Schema({
  name: { type: String, required: true },
  email: { type: String, unique: true, required: true },
  password: { type: String, required: true },
  role: { type: String, enum: ['Investor', 'Entrepreneur'], required: true },
  bio: String,
  history: String
});
const User = mongoose.model('User', userSchema);

// AUTH ENDPOINTS (Week 1)
app.post('/api/auth/register', async (req, res) => {
  try {
    const { name, email, password, role } = req.body;
    const hashedPassword = await bcrypt.hash(password, 10);
    const newUser = await User.create({ name, email, password: hashedPassword, role });
    const token = jwt.sign({ id: newUser._id, role: newUser.role }, process.env.JWT_SECRET);
    res.status(201).json({ token, user: { name, email, role, id: newUser._id } });
  } catch (err) {
    res.status(500).json({ error: "Registration failed. Email might exist." });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ error: "User not found" });
    
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) return res.status(400).json({ error: "Invalid credentials" });
    
    const token = jwt.sign({ id: user._id, role: user.role }, process.env.JWT_SECRET);
    res.json({ token, user: { name: user.name, email: user.email, role: user.role, id: user._id } });
  } catch (err) {
    res.status(500).json({ error: "Login failed" });
  }
});

// 3. MEETING SCHEMA & ENDPOINTS (Week 2)
const meetingSchema = new mongoose.Schema({
  title: String,
  date: String,
  time: String,
  entrepreneurId: String,
  investorId: String,
  status: { type: String, enum: ['Pending', 'Accepted', 'Rejected'], default: 'Pending' }
});
const Meeting = mongoose.model('Meeting', meetingSchema);

app.post('/api/meetings/schedule', async (req, res) => {
  try {
    const { title, date, time, entrepreneurId, investorId } = req.body;
    const conflict = await Meeting.findOne({ date, time });
    if (conflict) return res.status(400).json({ error: "Time slot already booked!" });

    const newMeeting = await Meeting.create({ title, date, time, entrepreneurId, investorId });
    res.status(201).json(newMeeting);
  } catch (err) {
    res.status(500).json({ error: "Error scheduling meeting" });
  }
});

app.put('/api/meetings/:id/status', async (req, res) => {
  try {
    const { status } = req.body;
    const updatedMeeting = await Meeting.findByIdAndUpdate(req.params.id, { status }, { new: true });
    res.json(updatedMeeting);
  } catch (err) {
    res.status(500).json({ error: "Error updating status" });
  }
});

// 4. DOCUMENT UPLOAD & METADATA (Week 2)
const docSchema = new mongoose.Schema({
  filename: String,
  uploadedBy: String,
  status: { type: String, default: 'Pending Signature' }
});
const Document = mongoose.model('Document', docSchema);

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, 'uploads/'),
  filename: (req, file, cb) => cb(null, Date.now() + '-' + file.originalname)
});
const upload = multer({ storage });

app.post('/api/documents/upload', upload.single('file'), async (req, res) => {
  try {
    const newDoc = await Document.create({
      filename: req.file.filename,
      uploadedBy: req.body.userId
    });
    res.status(201).json({ message: "File uploaded successfully!", doc: newDoc });
  } catch (err) {
    res.status(500).json({ error: "Upload failed" });
  }
});

// 5. WEBRTC SIGNALING VIA SOCKET.IO (Week 2)
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

io.on('connection', (socket) => {
  console.log('User connected to video signaling:', socket.id);
  
  socket.on('join-room', (roomId) => {
    socket.join(roomId);
    socket.to(roomId).emit('user-connected', socket.id);
  });

  socket.on('disconnect', () => {
    console.log('User disconnected:', socket.id);
  });
  // Handle text message relaying
  socket.on('send-message', async (data) => {
    const { senderId, receiverId, message } = data;
    try {
      // Save message directly to database
      const savedMessage = await Message.create({ senderId, receiverId, message });
      // Broadcast live to everyone in the chat room
      io.emit('receive-message', savedMessage);
    } catch (err) {
      console.log('Error saving live socket message:', err);
    }
  });
});

// ==========================================
// 6. COLLABORATION REQUESTS & MESSAGING (Week 3)
// ==========================================

// Schema for tracking Investor-Entrepreneur connections
const collaborationSchema = new mongoose.Schema({
  entrepreneurId: { type: String, required: true },
  investorId: { type: String, required: true },
  status: { type: String, enum: ['Pending', 'Connected', 'Declined'], default: 'Pending' },
  createdAt: { type: Date, default: Date.now }
});
const Collaboration = mongoose.model('Collaboration', collaborationSchema);

// Schema for storing real-time messages
const messageSchema = new mongoose.Schema({
  senderId: { type: String, required: true },
  receiverId: { type: String, required: true },
  message: { type: String, required: true },
  timestamp: { type: Date, default: Date.now }
});
const Message = mongoose.model('Message', messageSchema);

// Endpoint to send a collaboration request
app.post('/api/collaboration/request', async (req, res) => {
  try {
    const { entrepreneurId, investorId } = req.body;
    
    // Check if a request already exists
    const existing = await Collaboration.findOne({ entrepreneurId, investorId });
    if (existing) return res.status(400).json({ error: "Collaboration request already sent!" });

    const request = await Collaboration.create({ entrepreneurId, investorId });
    res.status(201).json({ message: "Collaboration request sent successfully", request });
  } catch (err) {
    res.status(500).json({ error: "Error sending request" });
  }
});

// Endpoint to accept/decline a collaboration request
app.put('/api/collaboration/respond/:id', async (req, res) => {
  try {
    const { status } = req.body; // Expects 'Connected' or 'Declined'
    const updated = await Collaboration.findByIdAndUpdate(req.params.id, { status }, { new: true });
    res.json({ message: `Request updated to ${status}`, updated });
  } catch (err) {
    res.status(500).json({ error: "Error updating request status" });
  }
});

// Endpoint to fetch message history between two users
app.get('/api/messages/:user1/:user2', async (req, res) => {
  try {
    const { user1, user2 } = req.params;
    const history = await Message.find({
      $or: [
        { senderId: user1, receiverId: user2 },
        { senderId: user2, receiverId: user1 }
      ]
    }).sort({ timestamp: 1 });
    res.json(history);
  } catch (err) {
    res.status(500).json({ error: "Error fetching messages" });
  }
});


// START
const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
