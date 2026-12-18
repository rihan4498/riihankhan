(() => {
  'use strict';

  /* -------------------------------------------------------------------------
     1. Scroll-Driven Background Frame Animation Engine
     ------------------------------------------------------------------------- */
  const FRAME_COUNT = 96;
  const FRAME_DIR = 'video_frames_1080p';
  const CONCURRENCY = 6;
  const SMOOTHING_SPEED = 11.5;
  const PROGRESS_EPSILON = 0.0002;
  const KEYFRAME_STRIDE = 8;

  const canvas = document.getElementById('sequence-canvas');
  const ctx = canvas ? canvas.getContext('2d', { alpha: false }) : null;
  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  const frames = new Array(FRAME_COUNT).fill(null);
  const loaded = new Array(FRAME_COUNT).fill(false);
  const queued = new Array(FRAME_COUNT).fill(false);

  let viewWidth = 0;
  let viewHeight = 0;
  let dpr = 1;

  let targetProgress = 0;
  let currentProgress = 0;
  let lastTimestamp = 0;
  let rafId = null;

  let lastDrawnIndex = -1;
  let lastDrawnOffsetX = NaN;
  let needsRedraw = true;

  function framePath(index) {
    return `${FRAME_DIR}/frame_${String(index + 1).padStart(4, '0')}.png`;
  }

  function getScrollProgress() {
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    return Math.min(Math.max(window.scrollY / maxScroll, 0), 1);
  }

  function getTargetFrameIndex(progress) {
    const clamped = Math.min(1, Math.max(0, progress));
    return Math.min(FRAME_COUNT - 1, Math.round(clamped * (FRAME_COUNT - 1)));
  }

  function smoothstep(edge0, edge1, value) {
    const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  }

  function findBestLoadedFrame(desiredIndex) {
    if (loaded[desiredIndex]) return desiredIndex;

    for (let offset = 1; offset < FRAME_COUNT; offset++) {
      const prev = desiredIndex - offset;
      if (prev >= 0 && loaded[prev]) return prev;

      const next = desiredIndex + offset;
      if (next < FRAME_COUNT && loaded[next]) return next;
    }

    return -1;
  }

  function resizeCanvas() {
    if (!canvas || !ctx) return;
    const nextWidth = Math.max(1, window.innerWidth);
    const nextHeight = Math.max(1, window.innerHeight);
    const nextDpr = Math.min(window.devicePixelRatio || 1, 2);

    if (nextWidth === viewWidth && nextHeight === viewHeight && nextDpr === dpr) {
      return;
    }

    viewWidth = nextWidth;
    viewHeight = nextHeight;
    dpr = nextDpr;

    canvas.width = Math.round(viewWidth * dpr);
    canvas.height = Math.round(viewHeight * dpr);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    needsRedraw = true;
    targetProgress = getScrollProgress();
    scheduleLoop();
  }

  function computeHeroShift(progress) {
    if (viewWidth < 860) return 0;
    const blend = 1 - smoothstep(0, 0.24, progress);
    return Math.round(viewWidth * 0.16 * blend);
  }

  function computeDrawRect(imgWidth, imgHeight, shiftX) {
    const viewAspect = viewWidth / viewHeight;

    let scale;
    if (viewAspect >= 1.15 && viewAspect <= 1.85) {
      scale = Math.max(viewWidth / imgWidth, viewHeight / imgHeight);
    } else if (viewAspect < 1.15) {
      const containScale = Math.min(viewWidth / imgWidth, viewHeight / imgHeight);
      const coverScale = Math.max(viewWidth / imgWidth, viewHeight / imgHeight);
      scale = Math.min(coverScale, containScale * 1.4);
    } else {
      scale = viewHeight / imgHeight;
    }

    const drawWidth = imgWidth * scale;
    const drawHeight = imgHeight * scale;
    const dx = (viewWidth - drawWidth) * 0.5 + shiftX;
    const dy = (viewHeight - drawHeight) * 0.5;

    return { dx, dy, drawWidth, drawHeight };
  }

  function featherHorizontalEdges(dx, drawWidth) {
    const feather = Math.min(48, drawWidth * 0.06);

    if (dx > 1) {
      const leftGrad = ctx.createLinearGradient(dx, 0, dx + feather, 0);
      leftGrad.addColorStop(0, '#000000');
      leftGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = leftGrad;
      ctx.fillRect(dx - 1, 0, feather + 1, viewHeight);
    }

    const rightEdge = dx + drawWidth;
    if (rightEdge < viewWidth - 1) {
      const rightGrad = ctx.createLinearGradient(rightEdge - feather, 0, rightEdge, 0);
      rightGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
      rightGrad.addColorStop(1, '#000000');
      ctx.fillStyle = rightGrad;
      ctx.fillRect(rightEdge - feather, 0, feather + 1, viewHeight);
    }
  }

  function drawFrame(frameIndex, shiftX, progress) {
    if (!ctx) return;
    const img = frames[frameIndex];
    if (!img) return;

    const isLight = document.documentElement.dataset.theme === 'light';
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, viewWidth, viewHeight);

    const imgWidth = img.naturalWidth || 1920;
    const imgHeight = img.naturalHeight || 1080;
    const { dx, dy, drawWidth, drawHeight } = computeDrawRect(imgWidth, imgHeight, shiftX);

    ctx.drawImage(img, dx, dy, drawWidth, drawHeight);
    featherHorizontalEdges(dx, drawWidth);

    // Keep the portrait vivid in both themes; use only a gentle contrast scrim below the hero
    const maxDim = isLight ? 0.14 : 0.24;
    const dimAlpha = maxDim * smoothstep(0.08, 0.35, progress);
    if (dimAlpha > 0.005) {
      ctx.fillStyle = `rgba(0, 0, 0, ${dimAlpha.toFixed(3)})`;
      ctx.fillRect(0, 0, viewWidth, viewHeight);
    }

    lastDrawnIndex = frameIndex;
    lastDrawnOffsetX = shiftX;
    needsRedraw = false;
  }

  function renderCurrentState() {
    const desiredIndex = getTargetFrameIndex(currentProgress);
    const bestIndex = findBestLoadedFrame(desiredIndex);
    const shiftX = computeHeroShift(currentProgress);

    if (
      bestIndex !== -1 &&
      (needsRedraw || bestIndex !== lastDrawnIndex || Math.abs(shiftX - lastDrawnOffsetX) >= 1)
    ) {
      drawFrame(bestIndex, shiftX, currentProgress);
    }
  }

  function tick(timestamp) {
    if (!lastTimestamp) lastTimestamp = timestamp;
    const dt = Math.min((timestamp - lastTimestamp) / 1000, 0.05);
    lastTimestamp = timestamp;

    if (reducedMotionQuery.matches) {
      currentProgress = targetProgress;
    } else {
      const alpha = 1 - Math.exp(-SMOOTHING_SPEED * dt);
      currentProgress += (targetProgress - currentProgress) * alpha;
      if (Math.abs(targetProgress - currentProgress) < PROGRESS_EPSILON) {
        currentProgress = targetProgress;
      }
    }

    renderCurrentState();

    if (currentProgress !== targetProgress || needsRedraw) {
      rafId = window.requestAnimationFrame(tick);
    } else {
      rafId = null;
      lastTimestamp = 0;
    }
  }

  function scheduleLoop() {
    if (rafId === null) {
      lastTimestamp = 0;
      rafId = window.requestAnimationFrame(tick);
    }
  }

  function loadSingleFrame(index, highPriority = false) {
    return new Promise((resolve) => {
      const img = new Image();
      if (highPriority && 'fetchPriority' in img) {
        img.fetchPriority = 'high';
      }

      const markReady = () => {
        frames[index] = img;
        loaded[index] = true;

        const desiredIndex = getTargetFrameIndex(currentProgress);
        if (lastDrawnIndex !== desiredIndex) {
          scheduleLoop();
        }
        resolve();
      };

      img.onload = () => {
        if (typeof img.decode === 'function') {
          img.decode().then(markReady, markReady);
        } else {
          markReady();
        }
      };

      img.onerror = () => resolve();
      img.src = framePath(index);
    });
  }

  function buildInitialQueue() {
    const order = [];
    for (let i = KEYFRAME_STRIDE; i < FRAME_COUNT; i += KEYFRAME_STRIDE) {
      if (!queued[i]) {
        order.push(i);
        queued[i] = true;
      }
    }
    if (!queued[FRAME_COUNT - 1]) {
      order.push(FRAME_COUNT - 1);
      queued[FRAME_COUNT - 1] = true;
    }
    for (let i = 0; i < FRAME_COUNT; i++) {
      if (!queued[i]) {
        order.push(i);
        queued[i] = true;
      }
    }
    return order;
  }

  async function preloadRemainingFrames() {
    const queue = buildInitialQueue();
    let cursor = 0;

    function pickNextIndex() {
      const desired = getTargetFrameIndex(targetProgress);
      let bestIdx = -1;
      let bestDist = 4;

      for (let i = cursor; i < queue.length; i++) {
        const frameIdx = queue[i];
        if (frameIdx === -1) continue;
        const dist = Math.abs(frameIdx - desired);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
          if (dist === 0) break;
        }
      }

      if (bestIdx !== -1) {
        const chosen = queue[bestIdx];
        queue[bestIdx] = -1;
        return chosen;
      }

      while (cursor < queue.length && queue[cursor] === -1) {
        cursor++;
      }
      if (cursor >= queue.length) return -1;
      const chosen = queue[cursor];
      queue[cursor] = -1;
      cursor++;
      return chosen;
    }

    async function worker() {
      while (true) {
        const nextFrame = pickNextIndex();
        if (nextFrame === -1) return;
        await loadSingleFrame(nextFrame, false);
      }
    }

    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  }

  /* -------------------------------------------------------------------------
     2. Portfolio UI Interactions & Dynamic Components
     ------------------------------------------------------------------------- */
  const PROJECTS = {
    'rural-health-connect': {
      eyebrow: 'FEATURED PROJECT',
      title: 'Rural Health Connect',
      summary:
        'A live web application focused on improving healthcare access for rural communities, featuring responsive interfaces and verified end-to-end patient and clinic workflows hosted on Vercel.',
      highlights: [
        'Built and deployed live on Vercel for accessible rural healthcare coordination',
        'Implemented responsive web interfaces across mobile and desktop screens',
        'Verified core user flows and edge cases end to end prior to release',
      ],
      tags: ['React', 'JavaScript', 'Responsive UI', 'Vercel'],
      liveUrl: 'https://rural-health-connect-779t0hswn-chatpate-coders.vercel.app',
    },
    'cold-chain': {
      eyebrow: 'FEATURED PROJECT',
      title: 'Cold Chain',
      summary:
        'A live cold-chain logistics and temperature monitoring web application built and deployed on Vercel, translating operational requirements into modular, reliable components.',
      highlights: [
        'Structured requirements into clear, modular UI and data workflows',
        'Real-time cold-storage status monitoring and threshold visibility',
        'Tested and verified end-to-end user flows and edge cases before deployment',
      ],
      tags: ['React', 'JavaScript', 'Logistics UI', 'Vercel'],
      liveUrl: 'https://cold-chain-279qym508-chatpate-coders.vercel.app',
    },
    tesla: {
      eyebrow: 'FEATURED PROJECT',
      title: 'Tesla',
      summary:
        'A responsive Tesla EV showcase web application hosted on Vercel, featuring minimalist vehicle sections, crisp visual hierarchy, and smooth interactive layout behavior.',
      highlights: [
        'Clean full-bleed EV product presentation across desktop and mobile',
        'Responsive navigation and interactive vehicle showcase sections',
        'Deployed live on Vercel for fast global loading',
      ],
      tags: ['HTML', 'CSS', 'JavaScript', 'Vercel'],
      liveUrl: 'https://tesla-beta-ten.vercel.app/',
    },
  };

  const BLOG_POSTS = [
    {
      title: 'Building 60fps Canvas Scroll Sequences Without Jank',
      date: 'November 2024',
      summary:
        'How priority frame decoding, requestAnimationFrame exponential damping, and HiDPI canvas transforms keep image sequences silky smooth.',
    },
    {
      title: 'Designing High-Contrast Dark Interfaces in React & Tailwind',
      date: 'October 2024',
      summary:
        'Balancing elevation, 1px hairline borders, and warm accent colors for crisp readability across OLED and standard displays.',
    },
    {
      title: 'Optimizing Core Web Vitals for Interactive Portfolios',
      date: 'September 2024',
      summary:
        'Practical strategies for eliminating layout shift, deferring non-critical assets, and shipping minimal client JavaScript.',
    },
  ];

  const TESTIMONIALS = [
    {
      quote:
        'Rihan is an exceptional developer. He delivers clean, maintainable code and ensures every detail is perfect. Highly recommended!',
      name: 'Priya Sharma',
      role: 'Product Manager, Rural Health Connect',
      initials: 'PS',
    },
    {
      quote:
        'Working with Rihan transformed our web presence. Our Core Web Vitals jumped into the green and user engagement doubled.',
      name: 'Rohan Mehta',
      role: 'Operations Lead, Cold Chain',
      initials: 'RM',
    },
    {
      quote:
        'His eye for motion and UI craftsmanship is rare. He translated complex Figma prototypes into responsive code ahead of schedule.',
      name: 'Elena Vance',
      role: 'Design Lead, Cohort',
      initials: 'EV',
    },
    {
      quote:
        'Reliable, communicative, and deeply knowledgeable in React and TypeScript. Rihan quickly became our go-to frontend engineer.',
      name: 'Karthik Nair',
      role: 'CTO, CloudPulse',
      initials: 'KN',
    },
    {
      quote:
        'From accessibility audits to micro-interactions, Rihan catches edge cases before anyone else notices them.',
      name: 'Ananya Rao',
      role: 'Engineering Manager, PixelCraft',
      initials: 'AR',
    },
  ];

  function setupNavigation() {
    const header = document.getElementById('site-header');
    const navLinks = Array.from(document.querySelectorAll('.main-nav a[data-section]'));
    const mobileToggle = document.getElementById('mobile-menu-toggle');
    const mobileDrawer = document.getElementById('mobile-nav-drawer');
    const sections = navLinks
      .map((link) => document.getElementById(link.dataset.section))
      .filter(Boolean);

    function updateHeaderAndActiveNav() {
      const scrollY = window.scrollY;
      if (header) {
        header.classList.toggle('scrolled', scrollY > 24);
      }

      const probeY = scrollY + 140;
      let activeId = 'home';
      for (const sec of sections) {
        if (probeY >= sec.offsetTop) {
          activeId = sec.id;
        }
      }

      for (const link of navLinks) {
        link.classList.toggle('active', link.dataset.section === activeId);
      }
    }

    if (mobileToggle && mobileDrawer) {
      const closeDrawer = () => {
        mobileDrawer.hidden = true;
        mobileToggle.setAttribute('aria-expanded', 'false');
      };

      mobileToggle.addEventListener('click', () => {
        const isOpen = !mobileDrawer.hidden;
        mobileDrawer.hidden = isOpen;
        mobileToggle.setAttribute('aria-expanded', String(!isOpen));
      });

      mobileDrawer.addEventListener('click', (event) => {
        if (event.target.closest('a, button')) {
          closeDrawer();
        }
      });

      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !mobileDrawer.hidden) {
          closeDrawer();
        }
      });
    }

    window.addEventListener('scroll', updateHeaderAndActiveNav, { passive: true });
    updateHeaderAndActiveNav();
  }

  function setupModal() {
    const backdrop = document.getElementById('modal-backdrop');
    const closeBtn = document.getElementById('modal-close');
    const eyebrowEl = document.getElementById('modal-eyebrow');
    const titleEl = document.getElementById('modal-title');
    const bodyEl = document.getElementById('modal-body');

    if (!backdrop || !closeBtn || !eyebrowEl || !titleEl || !bodyEl) {
      return { openProject: () => {}, openAllProjects: () => {}, openBlog: () => {} };
    }

    function clearBody() {
      while (bodyEl.firstChild) {
        bodyEl.removeChild(bodyEl.firstChild);
      }
    }

    function openModal(eyebrow, title, buildContent) {
      eyebrowEl.textContent = eyebrow;
      titleEl.textContent = title;
      clearBody();
      buildContent(bodyEl);
      backdrop.hidden = false;
      closeBtn.focus();
    }

    function closeModal() {
      backdrop.hidden = true;
    }

    closeBtn.addEventListener('click', closeModal);
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) closeModal();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !backdrop.hidden) closeModal();
    });

    function openProject(key) {
      const project = PROJECTS[key];
      if (!project) return;

      openModal(project.eyebrow, project.title, (container) => {
        const summary = document.createElement('p');
        summary.textContent = project.summary;
        container.appendChild(summary);

        const list = document.createElement('ul');
        list.style.paddingLeft = '18px';
        list.style.display = 'flex';
        list.style.flexDirection = 'column';
        list.style.gap = '6px';
        for (const item of project.highlights) {
          const li = document.createElement('li');
          li.textContent = item;
          list.appendChild(li);
        }
        container.appendChild(list);

        const tagRow = document.createElement('div');
        tagRow.className = 'modal-tag-list';
        for (const tag of project.tags) {
          const span = document.createElement('span');
          span.className = 'modal-tag';
          span.textContent = tag;
          tagRow.appendChild(span);
        }
        container.appendChild(tagRow);

        if (project.liveUrl) {
          const liveLink = document.createElement('a');
          liveLink.href = project.liveUrl;
          liveLink.target = '_blank';
          liveLink.rel = 'noopener noreferrer';
          liveLink.className = 'btn-primary';
          liveLink.style.alignSelf = 'flex-start';
          liveLink.textContent = 'VISIT LIVE SITE →';
          container.appendChild(liveLink);
        }
      });
    }

    function openAllProjects() {
      openModal('PORTFOLIO ARCHIVE', 'Selected Work', (container) => {
        for (const [key, project] of Object.entries(PROJECTS)) {
          const card = document.createElement('div');
          card.className = 'modal-list-card';

          const h4 = document.createElement('h4');
          h4.textContent = project.title;
          card.appendChild(h4);

          const p = document.createElement('p');
          p.textContent = project.summary;
          p.style.marginBottom = '10px';
          card.appendChild(p);

          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'view-all-link';
          btn.textContent = 'VIEW CASE STUDY →';
          btn.addEventListener('click', () => openProject(key));
          card.appendChild(btn);

          container.appendChild(card);
        }
      });
    }

    function openBlog() {
      openModal('ARTICLES & NOTES', 'Latest Writing', (container) => {
        for (const post of BLOG_POSTS) {
          const card = document.createElement('div');
          card.className = 'modal-list-card';

          const h4 = document.createElement('h4');
          h4.textContent = post.title;
          card.appendChild(h4);

          const meta = document.createElement('p');
          meta.textContent = post.date;
          meta.style.fontSize = '0.75rem';
          meta.style.color = '#ff5e00';
          meta.style.marginBottom = '6px';
          card.appendChild(meta);

          const body = document.createElement('p');
          body.textContent = post.summary;
          card.appendChild(body);

          container.appendChild(card);
        }
      });
    }

    return { openProject, openAllProjects, openBlog };
  }

  function setupProjectAndBlogTriggers(modal) {
    document.querySelectorAll('.project-card').forEach((card) => {
      card.addEventListener('click', (event) => {
        if (event.target.closest('a.project-open-btn')) return;
        modal.openProject(card.dataset.project);
      });
    });

    const viewAllBtn = document.getElementById('view-all-projects-btn');
    if (viewAllBtn) {
      viewAllBtn.addEventListener('click', modal.openAllProjects);
    }

    const blogButtons = [
      document.getElementById('open-blog-btn'),
      document.getElementById('mobile-blog-btn'),
    ];
    blogButtons.forEach((btn) => {
      if (btn) btn.addEventListener('click', modal.openBlog);
    });
  }

  function setupTestimonials() {
    const quoteEl = document.getElementById('testimonial-quote');
    const nameEl = document.getElementById('testimonial-name');
    const roleEl = document.getElementById('testimonial-role');
    const avatarEl = document.getElementById('testimonial-avatar');
    const prevBtn = document.getElementById('testimonial-prev');
    const nextBtn = document.getElementById('testimonial-next');
    const dots = Array.from(document.querySelectorAll('#testimonial-dots .dot'));

    if (!quoteEl || !nameEl || !roleEl || !avatarEl) return;

    let currentIndex = 0;

    function renderSlide(index) {
      currentIndex = (index + TESTIMONIALS.length) % TESTIMONIALS.length;
      const item = TESTIMONIALS[currentIndex];
      quoteEl.textContent = item.quote;
      nameEl.textContent = item.name;
      roleEl.textContent = item.role;
      avatarEl.textContent = item.initials;

      dots.forEach((dot, idx) => {
        dot.classList.toggle('active', idx === currentIndex);
      });
    }

    if (prevBtn) {
      prevBtn.addEventListener('click', () => renderSlide(currentIndex - 1));
    }
    if (nextBtn) {
      nextBtn.addEventListener('click', () => renderSlide(currentIndex + 1));
    }

    dots.forEach((dot) => {
      dot.addEventListener('click', () => {
        const idx = Number(dot.dataset.index);
        if (!Number.isNaN(idx)) renderSlide(idx);
      });
    });
  }

  function setupForms() {
    const contactForm = document.getElementById('contact-form');
    const contactStatus = document.getElementById('contact-status');

    if (contactForm && contactStatus) {
      contactForm.addEventListener('submit', (event) => {
        event.preventDefault();
        const formData = new FormData(contactForm);
        const name = String(formData.get('name') || '').trim();
        const email = String(formData.get('email') || '').trim();
        const message = String(formData.get('message') || '').trim();

        if (!name || !email || !message || !email.includes('@')) {
          contactStatus.textContent = 'Please complete all fields with a valid email.';
          contactStatus.classList.add('error');
          return;
        }

        contactStatus.classList.remove('error');
        contactStatus.textContent = `Thanks, ${name}! Your message has been sent.`;
        contactForm.reset();
      });
    }

    const newsletterForm = document.getElementById('newsletter-form');
    const newsletterStatus = document.getElementById('newsletter-status');

    if (newsletterForm && newsletterStatus) {
      newsletterForm.addEventListener('submit', (event) => {
        event.preventDefault();
        const formData = new FormData(newsletterForm);
        const email = String(formData.get('email') || '').trim();

        if (!email || !email.includes('@')) {
          newsletterStatus.textContent = 'Please enter a valid email address.';
          newsletterStatus.classList.add('error');
          return;
        }

        newsletterStatus.classList.remove('error');
        newsletterStatus.textContent = 'Subscribed! Updates will arrive in your inbox.';
        newsletterForm.reset();
      });
    }
  }

  function setupScrollRevealsAndStats() {
    const revealEls = Array.from(document.querySelectorAll('.reveal'));
    const statNumbers = Array.from(document.querySelectorAll('.stat-number'));
    let statsAnimated = false;

    function animateStats() {
      if (statsAnimated) return;
      statsAnimated = true;

      if (reducedMotionQuery.matches) return;

      const duration = 1100;
      const start = performance.now();

      function step(now) {
        const progress = Math.min(1, (now - start) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);

        for (const el of statNumbers) {
          const target = Number(el.dataset.target || 0);
          const suffix = el.dataset.suffix || '';
          el.textContent = `${Math.round(target * eased)}${suffix}`;
        }

        if (progress < 1) {
          window.requestAnimationFrame(step);
        }
      }

      window.requestAnimationFrame(step);
    }

    if (typeof IntersectionObserver !== 'function') {
      revealEls.forEach((el) => el.classList.add('is-visible'));
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            if (entry.target.classList.contains('stats-section')) {
              animateStats();
            }
            observer.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.04 }
    );

    revealEls.forEach((el) => observer.observe(el));
  }

  /* -------------------------------------------------------------------------
     3. Light / Dark Theme Switcher & Radial Transition
     ------------------------------------------------------------------------- */
  function setupTheme() {
    const THEME_KEY = 'rihan-theme';
    const root = document.documentElement;
    const toggleBtn = document.getElementById('theme-toggle');
    const themeMeta = document.querySelector('meta[name="theme-color"]');

    let switching = false;

    function getTheme() {
      return root.dataset.theme === 'light' ? 'light' : 'dark';
    }

    function applyTheme(nextTheme, persist) {
      root.dataset.theme = nextTheme;
      root.style.colorScheme = nextTheme;

      if (persist) {
        try {
          localStorage.setItem(THEME_KEY, nextTheme);
        } catch {}
      }

      if (themeMeta) {
        themeMeta.setAttribute('content', nextTheme === 'light' ? '#fffaf4' : '#050505');
      }

      if (toggleBtn) {
        const label = nextTheme === 'light' ? 'Switch to dark mode' : 'Switch to light mode';
        toggleBtn.setAttribute('aria-label', label);
        toggleBtn.setAttribute('title', label);
      }

      needsRedraw = true;
      renderCurrentState();
      scheduleLoop();
    }

    applyTheme(getTheme(), false);

    if (!toggleBtn) return;

    toggleBtn.addEventListener('click', () => {
      if (switching) return;

      const current = getTheme();
      const next = current === 'light' ? 'dark' : 'light';
      const startVT = document.startViewTransition;

      if (!startVT || reducedMotionQuery.matches) {
        applyTheme(next, true);
        return;
      }

      switching = true;
      toggleBtn.disabled = true;
      root.classList.add('theme-switching');

      const rect = toggleBtn.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const maxX = Math.max(cx, window.innerWidth - cx);
      const maxY = Math.max(cy, window.innerHeight - cy);
      const radius = Math.max(Math.hypot(maxX, maxY), 1);

      const transition = startVT.call(document, () => applyTheme(next, true));
      const cleanup = () => {
        switching = false;
        toggleBtn.disabled = false;
        root.classList.remove('theme-switching');
      };
      const safetyTimer = window.setTimeout(cleanup, 1200);

      transition.ready
        .then(() => {
          root.animate(
            {
              clipPath: [`circle(0px at ${cx}px ${cy}px)`, `circle(${radius}px at ${cx}px ${cy}px)`],
            },
            {
              duration: 850,
              easing: 'cubic-bezier(0.35, 0, 0.15, 1)',
              pseudoElement: '::view-transition-new(root)',
            }
          );
        })
        .catch(() => {});

      transition.finished.catch(() => {}).then(() => {
        window.clearTimeout(safetyTimer);
        cleanup();
      });
    });
  }

  async function init() {
    setupNavigation();
    setupTheme();
    const modal = setupModal();
    setupProjectAndBlogTriggers(modal);
    setupTestimonials();
    setupForms();
    setupScrollRevealsAndStats();

    if (!canvas || !ctx) return;

    resizeCanvas();
    currentProgress = getScrollProgress();
    targetProgress = currentProgress;

    const onScroll = () => {
      targetProgress = getScrollProgress();
      scheduleLoop();
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', resizeCanvas, { passive: true });

    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => resizeCanvas());
      ro.observe(document.documentElement);
    }

    const initialIndex = getTargetFrameIndex(currentProgress);
    queued[initialIndex] = true;
    await loadSingleFrame(initialIndex, true);

    if (initialIndex !== 0 && !queued[0]) {
      queued[0] = true;
      await loadSingleFrame(0, true);
    }

    preloadRemainingFrames();
  }

  init();
})();
