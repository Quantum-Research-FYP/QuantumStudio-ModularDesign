import React from 'react';

type Model = 'classical' | 'qke' | 'vqc' | 'hybrid';
// For each step: [how to read the picture, the equation in words, why this step matters]
type Guide = [string, string, string];

const GUIDE: Record<Model, Guide[]> = {
  vqc: [
    ['Each row of the table is one sample. The two feature columns go into the circuit. The label column is the correct answer.', 'x is one sample. x₁ to xₙ are its n features.', 'The model can only learn from what these numbers contain.'],
    ['Each horizontal line is a qubit, read left to right. H puts it halfway between 0 and 1. The P boxes store your values. The linked part stores how the two features relate.', '|0⟩^⊗n means all n qubits start at 0. U(x) is the gates built from your data. |Φ(x)⟩ is the resulting state.', 'A circuit cannot use ordinary numbers until they are turned into a quantum state.'],
    ['Each Ry box turns one qubit by an angle θ. The pink line is a CX gate: it flips the lower qubit when the upper one is 1.', 'W(θ) is all the adjustable gates. They act on your data state and give the new state |ψ⟩.', 'This is the only part of the quantum circuit that learns.'],
    ['Each bar is one possible result of reading two qubits. A taller bar appeared more often.', 'M says which results count as class 1. p is the share of those results.', 'Reading turns the quantum state into a number you can use.'],
    ['The curve shows the error for different angle values. The orange dot is now, the green dot is after one update.', 'θₖ is the current angle, ĝₖ the estimated slope, aₖ the step size. θₖ₊₁ is the new angle.', 'Repeating this is what training means.'],
  ],
  qke: [
    ['Each row is one sample. The kernel takes two rows at a time.', 'a and b are any two samples.', 'This model judges a sample by what it resembles.'],
    ['Lines are qubits. The boxes use the values of one sample as gate settings.', 'U(a) is the circuit built from sample a. |Φ(a)⟩ is its quantum state.', 'Each sample gets its own state, which can then be compared.'],
    ['U(a) runs first, then U(b) in reverse. If a equals b, the second undoes the first.', 'The dagger † means run the circuit backwards.', 'How much is left undone shows how different the samples are.'],
    ['Each bar is a result. Only the 00 bar is used: a taller bar means more similar.', 'K(a,b) is the chance of getting all zeros. It lies between 0 and 1.', 'This gives one similarity score for the pair.'],
    ['The solid line separates the classes. Dots on the dashed lines are the closest samples, and they fix where the line goes.', 'xᵢ are training samples, yᵢ their classes, αᵢ their importance, c a shift. The sign of f(x) gives the class.', 'This is the part that learns. The circuit stays unchanged.'],
  ],
  hybrid: [
    ['Each row is one sample with its features and correct answer.', 'x is the list of features of one sample.', 'Both the network and the circuit start from these values.'],
    ['Each feature is multiplied by a weight. The results are added, then squashed by σ into one value.', 'A holds the weights, b is the bias, σ limits the size, h is the output.', 'The network learns which mix of features to send to the qubits.'],
    ['h sets the data gates, then adjustable gates rotate and link the qubits.', 'U(h) loads the values, W(θ) holds the trainable angles.', 'This layer transforms the values in a way set by the circuit.'],
    ['The measured values are weighted into one score per class. The bars show those scores as percentages.', 'z is the measured values. C and d are learned. softmax makes the total 100%.', 'This turns circuit output into an answer.'],
    ['The curve is the error. Moving from the orange dot to the green dot lowers it.', 'w is any weight or angle, η the learning rate, ∇L the direction in which error rises. The minus sign goes the other way.', 'The network and the circuit improve together.'],
  ],
  classical: [
    ['Each row is one sample with its features and correct answer.', 'x is the list of features of one sample.', 'This is the baseline the quantum models are compared with.'],
    ['The top line shows raw values, the bottom line the same values after scaling. Arrows show where each one moves.', 'Subtract the average μ, then divide by the spread s.', 'It stops a large-valued feature from dominating.'],
    ['The three boxes show kinds of boundary: straight, curved and step-shaped.', 'f is the algorithm, w is what it has learned, ŷ is its answer.', 'The choice of algorithm decides which shapes are possible.'],
    ['Which side of the boundary a sample falls on decides its class.', 'ŷ is the predicted class. The hat means it is a prediction, not the true label.', 'Comparing it with the true label shows if the model was right.'],
    ['The curve is a general picture of error getting lower. Not every algorithm learns in these small steps.', 'Choose the w that gives fewer mistakes.', 'Test accuracy then shows if the learning works on new samples.'],
  ],
};

// What happens at each step, in the same order as the diagram
const PROCESS: Record<Model, string[]> = {
  vqc: [
    'The model receives one training sample: a set of feature values and its correct class. The features enter the circuit. The class is kept aside to measure the error later.',
    'The feature values are used to set the gates. The qubits move from their starting state to a state that represents this particular sample.',
    'A second set of gates, with adjustable angles, transforms that state. These angles determine how the model separates one class from another.',
    'The circuit is run many times and the results are counted. The counts give a probability, and the probability gives the predicted class.',
    'The prediction is compared with the correct class. The angles are adjusted to reduce the error, and the process repeats until the iteration limit is reached.',
  ],
  qke: [
    'Two samples are selected. The goal is not yet to predict a class, but to determine how similar these two samples are.',
    'The first sample is converted into a quantum state by using its feature values as gate settings.',
    'The circuit for the second sample is applied in reverse. Similar samples bring the qubits close to their starting state.',
    'The circuit is run many times. The share of runs in which every qubit returns to zero is the similarity score.',
    'The scores for all training pairs form a table. A support vector machine learns a class boundary from it, then classifies new samples by their similarity to training samples.',
  ],
  hybrid: [
    'The model receives one training sample and its correct class.',
    'A classical network layer combines the features into new values that will control the quantum circuit.',
    'The circuit loads those values, applies its trainable gates and is measured, producing numerical results.',
    'A final classical layer converts the measured results into a probability for each class. The highest one is the prediction.',
    'The prediction is compared with the correct class. The network weights and circuit angles are then updated together, and the process repeats for each training round.',
  ],
  classical: [
    'The model receives one training sample and its correct class.',
    'The feature values are adjusted to a comparable scale.',
    'The selected algorithm applies the rule it learned from the training data.',
    'The result of the rule is converted into a class.',
    'During training, the algorithm searches for a rule that makes fewer errors on the training samples.',
  ],
};

export const StepGuide: React.FC<{ model: Model; step: number }> = ({ model, step }) => {
  const [picture, maths, why] = GUIDE[model][step];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', margin: '0.6rem 0' }}>
      {[['What happens', PROCESS[model][step]], ['Reading the diagram', picture], ['Equation terms', maths], ['Purpose of this step', why]].map(([title, text]) => (
        <div key={title} style={{ padding: '0.6rem 0.8rem', borderLeft: '4px solid var(--color-primary)', borderRadius: 6, background: 'var(--color-surface-soft)', lineHeight: 1.6, fontSize: '0.88rem' }}>
          <strong>{title}</strong>
          <div>{text}</div>
        </div>
      ))}
    </div>
  );
};